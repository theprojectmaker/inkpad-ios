// Turns points into triangles: a smooth curve through the points, drawn as a
// ribbon whose width follows the pen. Triangles stay sharp at any zoom.
import UIKit

/// One corner of a triangle (must match `Vtx` in the shader).
struct Vtx {
  var x: Float
  var y: Float
  var z: Float     // the stroke's place in the paint order
  var c: UInt32    // r | g << 8 | b << 16 | a << 24
  var g: Float     // 1: pencil grain
}

/// Builds a ribbon one curve sample at a time. It's a value: copy it to try out
/// the end of a stroke (where the Pencil is right now) without disturbing the rest.
struct Ribbon {
  let rgb: UInt32
  let z: Float
  let grain: Float
  // Pencil lines carry how far across the line each corner sits (2 = middle, 1 and 3 = the two edges), so
  // the shader can rough up the edge. 0 means not pencil.
  private var gL: Float { grain > 0 ? 3 : 0 }
  private var gC: Float { grain > 0 ? 2 : 0 }
  private var gR: Float { grain > 0 ? 1 : 0 }
  private var started = false
  private var turning = false
  private var x: Float = 0, y: Float = 0, r: Float = 0, a: Float = 0
  private var dx: Float = 0, dy: Float = 0
  private var lx: Float = 0, ly: Float = 0, rx: Float = 0, ry: Float = 0, pc: UInt32 = 0
  private let broken: InkKind?             // .dash or .dot
  private var walked: Float = 0
  private var lastX: Float = 0, lastY: Float = 0, hasLast = false
  private var nextDot: Float = 0
  private var speck: UInt32 = 12345

  init(stroke rgb: UInt32, kind: InkKind, seq: UInt32) {
    self.rgb = rgb
    self.z = Ribbon.depth(seq)
    self.grain = kind == .pencil ? 1 : 0
    self.broken = kind == .dash || kind == .dot || kind == .spray ? kind : nil
  }

  static func depth(_ seq: UInt32) -> Float { Float(seq % 16_000_000 + 1) / 16_777_216 }

  private func color(_ a: Float) -> UInt32 { rgb | UInt32(max(0, min(255, a * 255 + 0.5))) << 24 }

  mutating func add(_ p: InkPoint, to out: inout [Vtx]) {
    guard let broken else { solid(p, to: &out); return }
    if hasLast { walked += ((p.x - lastX) * (p.x - lastX) + (p.y - lastY) * (p.y - lastY)).squareRoot() }
    lastX = p.x; lastY = p.y; hasLast = true
    if broken == .spray {
      // Specks scattered around the line. The same stroke always scatters the same way.
      if walked >= nextDot {
        for _ in 0..<6 {
          speck = speck &* 1664525 &+ 1013904223
          let angle = Float(speck >> 16) / 65536 * 2 * .pi
          speck = speck &* 1664525 &+ 1013904223
          let reach = (Float(speck >> 16) / 65536).squareRoot() * p.r
          x = p.x + cos(angle) * reach; y = p.y + sin(angle) * reach
          r = max(0.3, p.r * 0.08); a = p.a
          disc(to: &out, fine: false)
        }
        nextDot = walked + max(1, p.r * 0.3)
      }
      return
    }
    if broken == .dot {
      // A round dot every so often.
      if walked >= nextDot {
        x = p.x; y = p.y; r = p.r; a = p.a
        disc(to: &out)
        nextDot = walked + max(2.5, p.r * 3.4)
      }
      return
    }
    let on = max(3, p.r * 6.5), gap = max(2, p.r * 4)
    if walked.truncatingRemainder(dividingBy: on + gap) < on {
      solid(p, to: &out)
    } else if started {
      finish(to: &out)
      started = false
      turning = false
    }
  }

  private mutating func solid(_ p: InkPoint, to out: inout [Vtx]) {
    if !started {
      started = true
      x = p.x; y = p.y; r = p.r; a = p.a
      disc(to: &out)
      return
    }
    let mx = p.x - x, my = p.y - y
    let len = (mx * mx + my * my).squareRoot()
    // A step this small has no real direction, and treating one as a corner leaves a dot on the line.
    if len < 0.12 { return }
    let nx = mx / len, ny = my / len
    if !turning {
      turning = true
      setPair(normalX: -ny, normalY: nx, k: 1)
    } else if dx * nx + dy * ny < 0.9 {
      // A sharp corner: finish the ribbon, round the corner, start again.
      let (ax, ay) = (-dy, dx)
      quad(toLX: x + ax * r, toLY: y + ay * r, toRX: x - ax * r, toRY: y - ay * r, c: color(a), to: &out)
      disc(to: &out)
      setPair(normalX: -ny, normalY: nx, k: 1)
    } else {
      var ax = -dy - ny, ay = dx + nx
      let l = max(0.0001, (ax * ax + ay * ay).squareRoot())
      ax /= l; ay /= l
      let k = 1 / max(0.7, ax * -dy + ay * dx)
      quad(toLX: x + ax * r * k, toLY: y + ay * r * k, toRX: x - ax * r * k, toRY: y - ay * r * k, c: color(a), to: &out)
      setPair(normalX: ax, normalY: ay, k: k)
    }
    dx = nx; dy = ny
    x = p.x; y = p.y; r = p.r; a = p.a
  }

  /// Closes the end of the stroke.
  mutating func finish(to out: inout [Vtx]) {
    guard started, turning else { return }
    let (ax, ay) = (-dy, dx)
    quad(toLX: x + ax * r, toLY: y + ay * r, toRX: x - ax * r, toRY: y - ay * r, c: color(a), to: &out)
    disc(to: &out)
  }

  private mutating func setPair(normalX ax: Float, normalY ay: Float, k: Float) {
    lx = x + ax * r * k; ly = y + ay * r * k
    rx = x - ax * r * k; ry = y - ay * r * k
    pc = color(a)
  }

  private mutating func quad(toLX: Float, toLY: Float, toRX: Float, toRY: Float, c: UInt32, to out: inout [Vtx]) {
    out.append(Vtx(x: lx, y: ly, z: z, c: pc, g: gL))
    out.append(Vtx(x: rx, y: ry, z: z, c: pc, g: gR))
    out.append(Vtx(x: toLX, y: toLY, z: z, c: c, g: gL))
    out.append(Vtx(x: toLX, y: toLY, z: z, c: c, g: gL))
    out.append(Vtx(x: rx, y: ry, z: z, c: pc, g: gR))
    out.append(Vtx(x: toRX, y: toRY, z: z, c: c, g: gR))
    lx = toLX; ly = toLY; rx = toRX; ry = toRY; pc = c
  }

  /// A round cap or dot. `fine` caps have enough sides to stay round when zoomed far in
  /// (a dozen sides looked boxy at the tips of a line); spray specks don't need them.
  private func disc(to out: inout [Vtx], fine: Bool = true) {
    let c = color(a)
    // Just enough sides that the flat edges stray under 0.012 of a point from a true circle: still round
    // at full zoom, with about half the triangles a fixed count needed (they are drawn, and kept, per cap).
    let n = fine ? max(14, min(96, Int((Float.pi / acos(max(0.5, 1 - 0.012 / max(0.05, r)))).rounded(.up)))) : max(8, min(20, Int(5 + r * 5)))
    let step = 2 * Float.pi / Float(n)
    var px = x + r, py = y
    for i in 1...n {
      let t = step * Float(i)
      let qx = x + r * cos(t), qy = y + r * sin(t)
      out.append(Vtx(x: x, y: y, z: z, c: c, g: gC))
      out.append(Vtx(x: px, y: py, z: z, c: c, g: gL))
      out.append(Vtx(x: qx, y: qy, z: z, c: c, g: gL))
      px = qx; py = qy
    }
  }
}

enum InkMesh {
  /// How far the flat pieces may stray from the true curve, in canvas points.
  private static let tolerance: Float = 0.02

  /// The curve from p1 to p2 (p0 and p3 are its neighbours): a centripetal
  /// Catmull-Rom spline, which never loops or overshoots when points bunch up.
  static func curve(_ p0: InkPoint, _ p1: InkPoint, _ p2: InkPoint, _ p3: InkPoint, ribbon: inout Ribbon, out: inout [Vtx]) {
    let d1 = hypot(p1.x - p0.x, p1.y - p0.y).squareRoot()
    let d2 = hypot(p2.x - p1.x, p2.y - p1.y).squareRoot()
    let d3 = hypot(p3.x - p2.x, p3.y - p2.y).squareRoot()
    if d2 < 0.001 { ribbon.add(p2, to: &out); return }
    var b1x = p1.x, b1y = p1.y, b2x = p2.x, b2y = p2.y
    if d1 > 0.001 {
      let k = 3 * d1 * (d1 + d2), m = 2 * d1 * d1 + 3 * d1 * d2 + d2 * d2
      b1x = (d1 * d1 * p2.x - d2 * d2 * p0.x + m * p1.x) / k
      b1y = (d1 * d1 * p2.y - d2 * d2 * p0.y + m * p1.y) / k
    }
    if d3 > 0.001 {
      let k = 3 * d3 * (d3 + d2), m = 2 * d3 * d3 + 3 * d3 * d2 + d2 * d2
      b2x = (d3 * d3 * p1.x - d2 * d2 * p3.x + m * p2.x) / k
      b2y = (d3 * d3 * p1.y - d2 * d2 * p3.y + m * p2.y) / k
    }
    let bend = max(abs(p1.x - 2 * b1x + b2x) + abs(p1.y - 2 * b1y + b2y), abs(b1x - 2 * b2x + p2.x) + abs(b1y - 2 * b2y + p2.y))
    let n = max(1, min(24, Int((bend * 0.75 / tolerance).squareRoot().rounded(.up))))
    if n > 1 {
      for i in 1..<n {
        let t = Float(i) / Float(n), u = 1 - t
        let w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t
        ribbon.add(InkPoint(x: w0 * p1.x + w1 * b1x + w2 * b2x + w3 * p2.x,
                            y: w0 * p1.y + w1 * b1y + w2 * b2y + w3 * p2.y,
                            r: p1.r + (p2.r - p1.r) * t,
                            a: p1.a + (p2.a - p1.a) * t), to: &out)
      }
    }
    ribbon.add(p2, to: &out)
  }

  /// The curve for segment `s` of a list of points.
  static func segment(_ s: Int, of pts: [InkPoint], ribbon: inout Ribbon, out: inout [Vtx]) {
    curve(pts[max(0, s - 1)], pts[s], pts[s + 1], pts[min(pts.count - 1, s + 2)], ribbon: &ribbon, out: &out)
  }

  /// A filled shape: thin bands across it, so any outline fills correctly, even one that crosses itself.
  /// The band edges sit under the shape's outline, which is drawn on top.
  static func filled(_ stroke: InkStroke) -> [Vtx] {
    let pts = stroke.pts
    var out: [Vtx] = []
    guard pts.count >= 3 else { return out }
    let ys = pts.map(\.y)
    let lo = ys.min() ?? 0, hi = ys.max() ?? 0
    let step = max(0.6, (hi - lo) / 1200)
    let z = Ribbon.depth(stroke.seq)
    let c = stroke.rgb | UInt32(max(0, min(255, (pts[0].a) * 255 + 0.5))) << 24
    var y = lo
    while y < hi {
      let mid = y + step / 2
      var xs: [Float] = []
      for i in 0..<pts.count {
        let a = pts[i], b = pts[(i + 1) % pts.count]
        if (a.y <= mid) != (b.y <= mid) { xs.append(a.x + (mid - a.y) / (b.y - a.y) * (b.x - a.x)) }
      }
      xs.sort()
      var k = 0
      while k + 1 < xs.count {
        let l = xs[k], r = xs[k + 1], top = y, bottom = y + step
        out.append(Vtx(x: l, y: top, z: z, c: c, g: 0))
        out.append(Vtx(x: r, y: top, z: z, c: c, g: 0))
        out.append(Vtx(x: l, y: bottom, z: z, c: c, g: 0))
        out.append(Vtx(x: l, y: bottom, z: z, c: c, g: 0))
        out.append(Vtx(x: r, y: top, z: z, c: c, g: 0))
        out.append(Vtx(x: r, y: bottom, z: z, c: c, g: 0))
        k += 2
      }
      y += step
    }
    return out
  }

  static func triangles(_ stroke: InkStroke) -> [Vtx] {
    if stroke.kind == .fill { return filled(stroke) }
    var out: [Vtx] = []
    out.reserveCapacity(stroke.pts.count * 18 + 120)
    var ribbon = Ribbon(stroke: stroke.rgb, kind: stroke.kind, seq: stroke.seq)
    guard let first = stroke.pts.first else { return out }
    ribbon.add(first, to: &out)
    if stroke.pts.count > 1 {
      for s in 0..<(stroke.pts.count - 1) { segment(s, of: stroke.pts, ribbon: &ribbon, out: &out) }
    }
    ribbon.finish(to: &out)
    return out
  }
}

/// The stroke being written. Everything already settled goes in `stable` and is never
/// rebuilt; `tail` (the last bit plus where the Pencil is heading) is redone each frame.
final class WetInk {
  private(set) var pts: [InkPoint] = []
  let rgb: UInt32
  let kind: InkKind
  let seq: UInt32
  private var ribbon: Ribbon
  private var settled = 0
  private var rawBefore = InkPoint(x: 0, y: 0, r: 0, a: 0)
  private var rawLast = InkPoint(x: 0, y: 0, r: 0, a: 0)
  private(set) var stable: [Vtx] = []
  private(set) var tail: [Vtx] = []
  private(set) var generation = 0     // bumped when `stable` is thrown away

  init(rgb: UInt32, kind: InkKind, seq: UInt32) {
    self.rgb = rgb
    self.kind = kind
    self.seq = seq
    ribbon = Ribbon(stroke: rgb, kind: kind, seq: seq)
    stable.reserveCapacity(4096)
  }

  /// Replaces the whole line (shape lock).
  func reset(_ points: [InkPoint]) {
    pts = points
    settled = 0
    stable.removeAll(keepingCapacity: true)
    ribbon = Ribbon(stroke: rgb, kind: kind, seq: seq)
    generation += 1
    if let f = pts.first { ribbon.add(f, to: &stable) }
    refresh(ahead: [])
  }

  /// Adds a point and eases the one before it towards its neighbours, which takes out
  /// the fine shake of a hand. Nobody sees the delay: the tail always reaches the Pencil.
  func append(_ p: InkPoint) {
    let n = pts.count
    if n >= 2 {
      let a = rawBefore, b = rawLast
      pts[n - 1].x = 0.25 * a.x + 0.5 * b.x + 0.25 * p.x
      pts[n - 1].y = 0.25 * a.y + 0.5 * b.y + 0.25 * p.y
    }
    rawBefore = n == 0 ? p : rawLast
    rawLast = p
    pts.append(p)
    if pts.count == 1 { ribbon.add(p, to: &stable) }
  }

  /// Redoes the unsettled end, running on through `ahead` (the live Pencil position and its predictions).
  func refresh(ahead: [InkPoint]) {
    // A segment settles once no point it depends on can still be eased.
    while settled < pts.count - 3 {
      InkMesh.segment(settled, of: pts, ribbon: &ribbon, out: &stable)
      settled += 1
    }
    tail.removeAll(keepingCapacity: true)
    var r = ribbon
    // Only the end of the stroke: the cost stays the same however long the line gets.
    let start = max(0, settled - 1)
    let end = Array(pts[start...]) + ahead
    let from = settled - start
    if end.count > 1 && from < end.count - 1 {
      for s in from..<(end.count - 1) { InkMesh.segment(s, of: end, ribbon: &r, out: &tail) }
    }
    r.finish(to: &tail)
  }
}

/// The same ink drawn with Core Graphics: PDFs, thumbnails, and any device without Metal.
enum InkRaster {
  static func cgColor(_ rgb: UInt32, alpha: CGFloat) -> CGColor {
    UIColor(red: CGFloat(rgb & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255, blue: CGFloat(rgb >> 16 & 255) / 255, alpha: alpha).cgColor
  }

  /// Fills triangles as one shape, so they show no seams and never darken where they overlap.
  static func fill(_ v: [Vtx], rgb: UInt32, alpha: CGFloat, in ctx: CGContext) {
    guard v.count >= 3 else { return }
    ctx.beginPath()
    var i = 0
    while i + 2 < v.count {
      let a = v[i], b = v[i + 1], c = v[i + 2]
      let flip = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0
      let (m, n) = flip ? (c, b) : (b, c)
      ctx.move(to: CGPoint(x: CGFloat(a.x), y: CGFloat(a.y)))
      ctx.addLine(to: CGPoint(x: CGFloat(m.x), y: CGFloat(m.y)))
      ctx.addLine(to: CGPoint(x: CGFloat(n.x), y: CGFloat(n.y)))
      ctx.closePath()
      i += 3
    }
    ctx.setFillColor(cgColor(rgb, alpha: alpha))
    ctx.fillPath(using: .winding)
  }

  static func draw(_ s: InkStroke, in ctx: CGContext) {
    let mean = s.pts.reduce(Float(0)) { $0 + $1.a } / Float(max(1, s.pts.count))
    if s.kind == .pencil { Graphite.draw(InkMesh.triangles(s), rgb: s.rgb, pressure: mean, in: ctx); return }
    fill(InkMesh.triangles(s), rgb: s.rgb, alpha: CGFloat(mean), in: ctx)
  }

  /// The ink inside `rect`, drawn with `rect`'s corner at the context's origin.
  static func draw(_ strokes: [InkStroke], rect: CGRect, in ctx: CGContext) {
    ctx.saveGState()
    ctx.clip(to: CGRect(origin: .zero, size: rect.size))
    ctx.translateBy(x: -rect.minX, y: -rect.minY)
    for s in strokes where s.bounds.intersects(rect) { draw(s, in: ctx) }
    ctx.restoreGState()
  }

  /// A clear picture of the ink inside `rect`; nil if there's none there.
  static func image(_ strokes: [InkStroke], rect: CGRect, scale: CGFloat) -> UIImage? {
    guard strokes.contains(where: { $0.bounds.intersects(rect) }) else { return nil }
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = scale
    fmt.opaque = false
    return UIGraphicsImageRenderer(size: rect.size, format: fmt).image { draw(strokes, rect: rect, in: $0.cgContext) }
  }
}

/// Pencil, crayon, charcoal and wax drawn with Core Graphics (pictures while pinching, thumbnails, PDFs):
/// the stroke is cut out of a tile of paper grain, so it looks like the grain the GPU draws.
enum Graphite {
  private static let cell = 64          // the tile is this many points square and repeats
  private static let ppp = 6            // pixels per point in the tile
  private static let levels = 10
  private static let lock = NSLock()
  nonisolated(unsafe) private static var toothMap: [Float]?
  nonisolated(unsafe) private static var tiles: [UInt64: UIImage] = [:]

  private static func hash(_ x: Int, _ y: Int, _ m: Int) -> Float {
    var h = UInt32(truncatingIfNeeded: (x % m + m) % m) &* 374761393 &+ UInt32(truncatingIfNeeded: (y % m + m) % m) &* 668265263
    h = (h ^ (h >> 13)) &* 1274126177
    return Float((h ^ (h >> 16)) & 0xFFFF) / 65535
  }

  /// Smooth value noise that repeats every `m` cells, so the tile joins up with itself.
  private static func noise(_ x: Float, _ y: Float, _ m: Int) -> Float {
    let ix = Int(floor(x)), iy = Int(floor(y))
    var fx = x - Float(ix), fy = y - Float(iy)
    fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy)
    let a = hash(ix, iy, m), b = hash(ix + 1, iy, m), c = hash(ix, iy + 1, m), d = hash(ix + 1, iy + 1, m)
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy
  }

  private static func tooth() -> [Float] {
    if let t = toothMap { return t }
    let n = cell * ppp
    var out = [Float](repeating: 0, count: n * n)
    for py in 0..<n {
      for px in 0..<n {
        let qx = Float(px) / Float(ppp), qy = Float(py) / Float(ppp)
        // every scale is a whole number of repeats across the tile (cell = 64 points)
        let t = noise(qx * 2, qy * 2, 128) * 0.5 + noise(qx * 5, qy * 5, 320) * 0.3 + noise(qx * 10, qy * 10, 640) * 0.2
        out[py * n + px] = max(0, min(1, (t - 0.5) * 2.7 + 0.5))
      }
    }
    toothMap = out
    return out
  }

  private static func tile(rgb: UInt32, level: Int) -> UIImage? {
    let key = UInt64(rgb) << 8 | UInt64(level)
    lock.lock(); defer { lock.unlock() }
    if let t = tiles[key] { return t }
    let n = cell * ppp
    let map = tooth()
    let press = Float(level) / Float(levels - 1)
    let thr = 1 - press * 0.96
    let r = Float(rgb & 255), g = Float(rgb >> 8 & 255), b = Float(rgb >> 16 & 255)
    var px = [UInt8](repeating: 0, count: n * n * 4)
    for i in 0..<(n * n) {
      let t = map[i]
      var c = max(0, min(1, (t - (thr - 0.07)) / 0.14)); c = c * c * (3 - 2 * c)
      let a = c * (0.5 + 0.47 * press) * (0.7 + 0.3 * t)
      px[i * 4] = UInt8(r * a); px[i * 4 + 1] = UInt8(g * a); px[i * 4 + 2] = UInt8(b * a); px[i * 4 + 3] = UInt8(a * 255)
    }
    guard let provider = CGDataProvider(data: Data(px) as CFData),
          let img = CGImage(width: n, height: n, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: n * 4, space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    else { return nil }
    if tiles.count > 60 { tiles.removeAll() }
    let ui = UIImage(cgImage: img, scale: CGFloat(ppp), orientation: .up)
    tiles[key] = ui
    return ui
  }

  static func draw(_ v: [Vtx], rgb: UInt32, pressure: Float, in ctx: CGContext) {
    guard v.count >= 3 else { return }
    let level = max(0, min(levels - 1, Int((pressure * Float(levels - 1)).rounded())))
    guard let img = tile(rgb: rgb, level: level) else { InkRaster.fill(v, rgb: rgb, alpha: CGFloat(pressure), in: ctx); return }
    ctx.saveGState()
    ctx.beginPath()
    var i = 0
    while i + 2 < v.count {
      let a = v[i], b = v[i + 1], c = v[i + 2]
      let flip = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0
      let (m, n) = flip ? (c, b) : (b, c)
      ctx.move(to: CGPoint(x: CGFloat(a.x), y: CGFloat(a.y)))
      ctx.addLine(to: CGPoint(x: CGFloat(m.x), y: CGFloat(m.y)))
      ctx.addLine(to: CGPoint(x: CGFloat(n.x), y: CGFloat(n.y)))
      ctx.closePath()
      i += 3
    }
    ctx.clip(using: .winding)
    let box = ctx.boundingBoxOfClipPath
    if !box.isNull && !box.isInfinite && !box.isEmpty {
      let c = CGFloat(cell)
      UIGraphicsPushContext(ctx)
      ctx.interpolationQuality = .none
      var y = floor(box.minY / c) * c
      while y < box.maxY {
        var x = floor(box.minX / c) * c
        while x < box.maxX { img.draw(in: CGRect(x: x, y: y, width: c, height: c)); x += c }
        y += c
      }
      UIGraphicsPopContext()
    }
    ctx.restoreGState()
  }
}
