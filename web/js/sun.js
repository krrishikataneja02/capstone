// Solar position (azimuth/altitude) — the SunCalc formulation, trimmed to what
// the scene needs. Accurate to a fraction of a degree, no dependency.
const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = RAD * 23.4397;

const toDays = (date) => date.valueOf() / DAY_MS - 0.5 + J1970 - J2000;
const declination = (l, b) => Math.asin(Math.sin(b) * Math.cos(OBLIQUITY) + Math.cos(b) * Math.sin(OBLIQUITY) * Math.sin(l));
const rightAscension = (l, b) => Math.atan2(Math.sin(l) * Math.cos(OBLIQUITY) - Math.tan(b) * Math.sin(OBLIQUITY), Math.cos(l));
const siderealTime = (d, lw) => RAD * (280.16 + 360.9856235 * d) - lw;
const solarMeanAnomaly = (d) => RAD * (357.5291 + 0.98560028 * d);

function eclipticLongitude(M) {
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  return M + C + RAD * 102.9372 + Math.PI;
}

/**
 * @returns {{azimuth:number, altitude:number}} radians. Azimuth is measured
 * from SOUTH, positive towards WEST (SunCalc convention).
 */
export function sunPosition(date, lat, lon) {
  const lw = RAD * -lon;
  const phi = RAD * lat;
  const d = toDays(date);
  const L = eclipticLongitude(solarMeanAnomaly(d));
  const dec = declination(L, 0);
  const H = siderealTime(d, lw) - rightAscension(L, 0);
  return {
    azimuth: Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)),
    altitude: Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H)),
  };
}

/** Unit vector towards the sun in scene space (x = east, y = up, z = south). */
export function sunDirection(date, lat, lon) {
  const { azimuth, altitude } = sunPosition(date, lat, lon);
  const c = Math.cos(altitude);
  return {
    x: -Math.sin(azimuth) * c, // azimuth from south, +west  ->  east component is -sin
    y: Math.sin(altitude),
    z: Math.cos(azimuth) * c,  // scene +z points south (north is -z)
    altitude,
  };
}
