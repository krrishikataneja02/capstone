"""
Public, read-only feed for the upes-twin 3D campus — GET /public/twin.

No login: the twin is a public student utility. It exposes only what a student is already
allowed to see (library and hostel occupancy, and how many classes are running in a block
right now). No energy, anomalies, people or timetables. Only buildings linked to a 3D
footprint (buildings.twin_ref) appear. The response is cached for 15 s.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import to_campus_local
from app.deps import get_db
from app.models import Building, Classroom, ClassroomKind, OccupancyRecord, Timetable, utcnow
from app.redis_client import cache_get, cache_set
from app.schemas import PublicTwinFeed

router = APIRouter(prefix="/public", tags=["public"])

_CACHE_KEY = "public:twin:v1"
_PUBLIC_KINDS = (ClassroomKind.library, ClassroomKind.hostel)


def build_public_feed(db: Session) -> dict:
    now = utcnow()
    local = to_campus_local(now)
    buildings = db.query(Building).filter(Building.twin_ref.isnot(None)).order_by(Building.id).all()
    if not buildings:
        return {"simulated": True, "campus_time": local, "buildings": []}
    ids = [b.id for b in buildings]

    rooms = db.query(Classroom).filter(Classroom.building_id.in_(ids)).all()
    room_building = {r.id: r.building_id for r in rooms}

    # latest reading per public room, in one query
    public_ids = [r.id for r in rooms if r.kind in _PUBLIC_KINDS]
    latest: dict[int, OccupancyRecord] = {}
    if public_ids:
        newest = (
            db.query(OccupancyRecord.classroom_id, func.max(OccupancyRecord.ts).label("ts"))
            .filter(OccupancyRecord.classroom_id.in_(public_ids))
            .group_by(OccupancyRecord.classroom_id)
            .subquery()
        )
        for rec in db.query(OccupancyRecord).join(
            newest,
            (OccupancyRecord.classroom_id == newest.c.classroom_id) & (OccupancyRecord.ts == newest.c.ts),
        ):
            latest[rec.classroom_id] = rec

    classes_now: dict[int, int] = {}
    if room_building:
        for slot in db.query(Timetable).filter(
            Timetable.classroom_id.in_(list(room_building)),
            Timetable.day_of_week == local.weekday(),
            Timetable.start_hour <= local.hour,
            Timetable.end_hour > local.hour,
        ):
            bid = room_building[slot.classroom_id]
            classes_now[bid] = classes_now.get(bid, 0) + 1

    out = []
    for b in buildings:
        spaces, updated = [], None
        for r in rooms:
            if r.building_id != b.id or r.kind not in _PUBLIC_KINDS:
                continue
            rec = latest.get(r.id)
            count = rec.count if rec else None
            spaces.append({
                "name": r.name,
                "kind": r.kind.value,
                "capacity": r.capacity,
                "occupancy": count,
                "utilization": round(count / r.capacity * 100, 1) if count is not None and r.capacity else None,
            })
            if rec and (updated is None or rec.ts > updated):
                updated = rec.ts
        out.append({
            "twin_ref": b.twin_ref,
            "name": b.name,
            "building_type": b.building_type,
            "classes_now": classes_now.get(b.id, 0),
            "public_spaces": spaces,
            "updated": updated,
        })
    # Every reading in this backend comes from the simulator until real sensors are wired in.
    return {"simulated": True, "campus_time": local, "buildings": out}


@router.get("/twin", response_model=PublicTwinFeed)
def public_twin(db: Session = Depends(get_db)):
    cached = cache_get(_CACHE_KEY)
    if cached is not None:
        return PublicTwinFeed.model_validate(cached)
    feed = PublicTwinFeed.model_validate(build_public_feed(db))
    cache_set(_CACHE_KEY, feed.model_dump(mode="json"), ttl_seconds=15)
    return feed
