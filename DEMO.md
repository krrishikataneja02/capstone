# Live demo script (about 6 minutes)

**Before you present (5 min early):**
1. Connect to Wi-Fi. The satellite ground streams live; without internet the twin still works with drawn ground.
2. Double-click **`start-demo.cmd`**. It starts the backend and the 3D twin and opens the browser. Keep both windows
   open.
3. Open `%LOCALAPPDATA%\upes-twin\seed-logins.txt` for the demo password. Don't show it on the projector.
4. Open the dashboard in a second tab (`http://localhost:3001/dashboard.html`) and sign in as `admin@upes.ac.in`.
5. Press F11 for full screen.

## 1. The twin (1.5 min): "a geo-accurate digital twin of Bidholi"
- The first view shows the campus on **real terrain** with the **real satellite ground**, real rooftops and the
  Himalayan foothills around it.
- Drag to orbit and scroll to zoom. Say: "Footprints come from Overture/OSM. Terrain is real elevation. The walls use
  textures made from our own photos of the granite and strip stone."
- Drag the **time slider**: the sun moves to the real position for Dehradun.
  - Midday (11:00 to 14:00) looks best and clearest, so start and end there.
  - Around **16:45** you get a low warm sun with long shadows across the valley.
  - After about 17:45 it's night (December), so the campus goes dark and the windows light up. Show it for a second,
    then slide back.

## 2. Search and directions (1.5 min): "a student utility"
- Type **`B11 305`** in the search bar. It flies to Block 11 and highlights floor 3.
- Press **Directions**, then **from Main Gate**. The walking route is drawn (A* over the path network).
- Press **Walk here** for a first-person walk (WASD or the joystick). Press Esc to leave.
- **Copy link** gives a shareable deep link to that room.

## 3. Live data and energy (1.5 min): "the backend makes it a twin, not a model"
- Bottom left, **Staff sign-in** as `facilities@upes.ac.in`. Blocks colour by energy per m², and open alerts pulse
  red.
- Click **Block 11**. Show the 24 h energy chart with the dashed forecast (Random Forest) and the alerts
  (Isolation Forest + z-score). Acknowledge one.
- Say clearly: "Sensor data is simulated until real meters exist."

## 4. Role dashboards (1.5 min): SRS FR-17
- Admin tab:
  - **Overview** (live through a WebSocket);
  - **What-if simulation**: run one, then compare before and after;
  - **Optimisation**: the Hungarian algorithm assigns rooms; press Apply.
- Mention the other roles:
  - facility manager: energy only;
  - faculty: timetable and attendance;
  - student: their timetable and attendance.
  Energy is limited to the admin and facility roles, and the backend enforces it.

## 5. Photoreal track (30 s): Blender
- Show `E:\upes-blender\renders\block6_photo_vs_render.jpg`. Say: "Rebuilt from one calibrated phone photo. The
  camera pose, scale and sun position are all computed, not guessed."

## If something goes wrong
| Problem | Fix |
|---|---|
| Ground is plain green | Wi-Fi is slow or offline. Carry on; everything else works. Reload once you're back online. |
| "Live now" or staff sign-in fails | The backend window was closed. Double-click `start-demo.cmd` again. |
| Login says wrong password | Copy it again from `seed-logins.txt`. Every account shares it. |
| Page is blank | Use Chrome or Edge with hardware acceleration on. |
