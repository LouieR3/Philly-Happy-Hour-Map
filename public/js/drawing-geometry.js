// Geometry helpers for Draw Philly, loaded by BOTH the page (window.DrawGeometry)
// and the server's validator (lib/drawing-validation.js via require). Sharing one
// copy means "is this outline valid?" has a single definition: the page can never
// hand the server something the server's own check would reject.
//
// Areas use a local equirectangular projection, accurate to well under 1% at city scale.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DrawGeometry = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LAT0 = 40;
  var KX = Math.cos((LAT0 * Math.PI) / 180) * 111320; // metres per degree of longitude
  var KY = 110574;                                    // metres per degree of latitude

  function project(pt) { return [pt[0] * KX, pt[1] * KY]; }

  function ringAreaM2(ring) {
    if (!ring || ring.length < 3) return 0;
    var p0 = project(ring[0]), s = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var a = project(ring[i]), b = project(ring[j]);
      s += (b[0] - p0[0]) * (a[1] - p0[1]) - (a[0] - p0[0]) * (b[1] - p0[1]);
    }
    return Math.abs(s / 2);
  }

  function ringCentroid(ring) {
    var p0 = project(ring[0]), a = 0, cx = 0, cy = 0;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var p = project(ring[i]), q = project(ring[j]);
      var xi = p[0] - p0[0], yi = p[1] - p0[1], xj = q[0] - p0[0], yj = q[1] - p0[1];
      var cross = xj * yi - xi * yj;
      a += cross; cx += (xj + xi) * cross; cy += (yj + yi) * cross;
    }
    a /= 2;
    if (Math.abs(a) < 1e-6) {
      var n = ring.length, sx = 0, sy = 0;
      ring.forEach(function (pt) { sx += pt[0]; sy += pt[1]; });
      return [sx / n, sy / n];
    }
    return [(cx / (6 * a) + p0[0]) / KX, (cy / (6 * a) + p0[1]) / KY];
  }

  // polys: array of polygons, each = [outerRing, ...holes]
  function multiPolygonStats(polys) {
    var area = 0, wx = 0, wy = 0, wsum = 0;
    polys.forEach(function (poly) {
      var outer = ringAreaM2(poly[0]), a = outer;
      for (var i = 1; i < poly.length; i++) a -= ringAreaM2(poly[i]);
      area += a;
      var c = ringCentroid(poly[0]);
      wx += c[0] * outer; wy += c[1] * outer; wsum += outer;
    });
    return { area_m2: area, centroid: wsum ? [wx / wsum, wy / wsum] : [0, 0] };
  }

  function distM(a, b) {
    var dx = (a[0] - b[0]) * KX, dy = (a[1] - b[1]) * KY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function orient(ax, ay, bx, by, cx, cy) {
    var v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    return v > 0 ? 1 : v < 0 ? -1 : 0;
  }
  function onSeg(ax, ay, bx, by, cx, cy) {
    return Math.min(ax, bx) <= cx && cx <= Math.max(ax, bx) && Math.min(ay, by) <= cy && cy <= Math.max(ay, by);
  }
  // True for crossings AND for touching (a vertex resting on another edge).
  function segmentsIntersect(p1, p2, p3, p4) {
    var o1 = orient(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
    var o2 = orient(p1[0], p1[1], p2[0], p2[1], p4[0], p4[1]);
    var o3 = orient(p3[0], p3[1], p4[0], p4[1], p1[0], p1[1]);
    var o4 = orient(p3[0], p3[1], p4[0], p4[1], p2[0], p2[1]);
    if (o1 !== o2 && o3 !== o4) return true;
    if (o1 === 0 && onSeg(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1])) return true;
    if (o2 === 0 && onSeg(p1[0], p1[1], p2[0], p2[1], p4[0], p4[1])) return true;
    if (o3 === 0 && onSeg(p3[0], p3[1], p4[0], p4[1], p1[0], p1[1])) return true;
    if (o4 === 0 && onSeg(p3[0], p3[1], p4[0], p4[1], p2[0], p2[1])) return true;
    return false;
  }

  // O(n^2) is fine: rings are capped at maxRingPoints (400).
  function ringSelfIntersects(ring) {
    var pts = ring.map(project), n = pts.length - 1; // n = number of edges
    for (var i = 0; i < n; i++) {
      for (var j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue; // first and last edge share the closing vertex
        if (segmentsIntersect(pts[i], pts[i + 1], pts[j], pts[j + 1])) return true;
      }
    }
    return false;
  }

  return {
    KX: KX, KY: KY, project: project, ringAreaM2: ringAreaM2, ringCentroid: ringCentroid,
    multiPolygonStats: multiPolygonStats, distM: distM, segmentsIntersect: segmentsIntersect,
    ringSelfIntersects: ringSelfIntersects,
  };
});
