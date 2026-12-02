// The zoom writing window: a box on the page, and a big strip along the bottom of the
// screen where writing lands in that box. Its own ink view mirrors the main one.
import UIKit

final class ZoomWriter: NSObject, UIGestureRecognizerDelegate {
  weak var owner: QuillCanvasView?
  let pad = UIView()
  private let art = UIImageView()
  let ink: InkView
  private let dim = CAShapeLayer()
  private let frameLine = CAShapeLayer()
  private let margin = UIView()
  private let controls = UIStackView()
  var rect: CGRect = .zero
  var capturing = false
  private var dragFrom: CGPoint?
  private var padHeight: CGFloat = 0

  init(owner: QuillCanvasView) {
    self.owner = owner
    ink = InkView(document: owner.document)
    super.init()
    pad.backgroundColor = .white
    pad.clipsToBounds = true
    pad.layer.borderWidth = 1
    pad.layer.borderColor = UIColor(red: 0.8, green: 0.83, blue: 0.9, alpha: 1).cgColor
    art.contentMode = .scaleToFill
    pad.addSubview(art)
    margin.backgroundColor = UIColor(red: 0.25, green: 0.42, blue: 0.95, alpha: 0.2)
    margin.isUserInteractionEnabled = false
    pad.addSubview(ink)
    pad.addSubview(margin)
    dim.fillRule = .evenOdd
    dim.fillColor = UIColor(white: 0, alpha: 0.09).cgColor
    frameLine.fillColor = nil
    frameLine.strokeColor = UIColor(red: 0.25, green: 0.42, blue: 0.95, alpha: 1).cgColor
    frameLine.lineWidth = 2
    controls.axis = .horizontal
    controls.spacing = 2
    controls.backgroundColor = .white
    controls.layer.cornerRadius = 12
    controls.isLayoutMarginsRelativeArrangement = true
    controls.layoutMargins = UIEdgeInsets(top: 2, left: 6, bottom: 2, right: 6)
    let items: [(String, String, Selector)] = [
      ("arrow.left", "Zoom window back", #selector(back)), ("arrow.right", "Zoom window forward", #selector(forward)),
      ("return", "Zoom window new line", #selector(newLine)), ("xmark", "Close zoom window", #selector(close)),
    ]
    for (icon, label, action) in items {
      let b = UIButton(type: .system)
      b.setImage(UIImage(systemName: icon), for: .normal)
      b.tintColor = UIColor(red: 0.23, green: 0.26, blue: 0.32, alpha: 1)
      b.accessibilityLabel = label
      b.contentEdgeInsets = UIEdgeInsets(top: 8, left: 10, bottom: 8, right: 10)
      b.addTarget(self, action: action, for: .touchUpInside)
      controls.addArrangedSubview(b)
    }
    pad.addSubview(controls)
  }

  func attach() {
    guard let o = owner else { return }
    o.layer.addSublayer(dim)
    o.layer.addSublayer(frameLine)
    o.addSubview(pad)
    o.ink.mirror = ink
    let z = max(0.01, o.canvas.zoomScale)
    let w = o.bounds.width * 0.5 / z
    let at = CGPoint(x: (o.canvas.contentOffset.x + o.bounds.width * 0.1) / z, y: (o.canvas.contentOffset.y + o.bounds.height * 0.3) / z)
    layout()
    move(to: CGRect(x: at.x, y: at.y, width: w, height: w * padHeight / max(1, o.bounds.width)))
  }

  func detach() {
    owner?.ink.mirror = nil
    dim.removeFromSuperlayer()
    frameLine.removeFromSuperlayer()
    pad.removeFromSuperview()
    ink.penUp()
  }

  func layout() {
    guard let o = owner else { return }
    padHeight = (o.bounds.height * 0.32).rounded()
    pad.frame = CGRect(x: 0, y: o.bounds.height - padHeight, width: o.bounds.width, height: padHeight)
    art.frame = pad.bounds
    ink.frame = pad.bounds
    margin.frame = CGRect(x: pad.bounds.width * 0.86, y: 0, width: pad.bounds.width * 0.14, height: padHeight)
    let size = controls.systemLayoutSizeFitting(UIView.layoutFittingCompressedSize)
    controls.frame = CGRect(x: pad.bounds.width - size.width - 10, y: 8, width: size.width, height: size.height)
    o.bringSubviewToFront(pad)
    syncBox()
  }

  /// The box on the page, wherever the page has scrolled to.
  func syncBox() {
    guard let o = owner, !rect.isEmpty else { return }
    let r = o.pageHost.convert(rect, to: o)
    let shade = UIBezierPath(rect: CGRect(x: 0, y: 0, width: o.bounds.width, height: o.bounds.height - padHeight))
    shade.append(UIBezierPath(roundedRect: r, cornerRadius: 6))
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    dim.path = shade.cgPath
    frameLine.path = UIBezierPath(roundedRect: r, cornerRadius: 6).cgPath
    CATransaction.commit()
  }

  func move(to r: CGRect) {
    guard let o = owner else { return }
    var n = r
    let content = o.pageHost.bounds
    n.origin.x = max(content.minX, min(content.maxX - n.width, n.origin.x))
    n.origin.y = max(content.minY, min(content.maxY - n.height, n.origin.y))
    rect = n
    syncBox()
    refresh()
  }

  /// Redraws what's under the writing strip.
  func refresh() {
    guard let o = owner, pad.bounds.width > 1, !rect.isEmpty else { return }
    let r = rect
    let size = pad.bounds.size
    let k = size.width / r.width
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = 2
    fmt.opaque = true
    art.image = UIGraphicsImageRenderer(size: size, format: fmt).image { c in
      UIColor.white.setFill()
      c.fill(CGRect(origin: .zero, size: size))
      c.cgContext.scaleBy(x: k, y: k)
      for (i, f) in o.frames.enumerated() where f.intersects(r) && i < o.specs.count {
        c.cgContext.saveGState()
        c.cgContext.translateBy(x: f.minX - r.minX, y: f.minY - r.minY)
        PageArt.draw(o.specs[i], in: c.cgContext)
        o.drawPictures(onPage: f, in: c.cgContext)
        o.drawTexts(onPage: f, in: c.cgContext)
        c.cgContext.restoreGState()
      }
    }
    ink.setPad(rect: r, size: size)
  }

  func contains(viewPoint p: CGPoint) -> Bool {
    guard let o = owner else { return false }
    return o.pageHost.convert(rect, to: o).insetBy(dx: -8, dy: -8).contains(p)
  }

  /// Where a touch in the strip lands on the page. nil: it isn't in the strip.
  func map(_ t: UITouch) -> CGPoint? {
    guard capturing else { return nil }
    let p = t.preciseLocation(in: pad)
    let k = rect.width / max(1, pad.bounds.width)
    return CGPoint(x: rect.minX + p.x * k, y: rect.minY + p.y * k)
  }

  func strokeEnded(_ bounds: CGRect) {
    if bounds.maxX > rect.minX + rect.width * 0.86 { forward() }
  }

  @objc func back() { move(to: rect.offsetBy(dx: -rect.width * 0.7, dy: 0)) }

  @objc func forward() {
    guard let o = owner else { return }
    if rect.maxX >= o.pageHost.bounds.maxX - 1 { newLine() } else { move(to: rect.offsetBy(dx: rect.width * 0.7, dy: 0)) }
  }

  @objc func newLine() {
    var n = rect
    n.origin.x = owner?.pageHost.bounds.minX ?? 0
    n.origin.y += n.height * 0.9
    move(to: n)
  }

  @objc func close() {
    owner?.onSelectionAction(["action": "zoomClosed"])
    owner?.setZoomWindow(false)
  }

  /// A finger on the box drags it; elsewhere on the page a tap moves it there.
  func drag(_ g: UIPanGestureRecognizer) {
    guard let o = owner else { return }
    let p = g.location(in: o.pageHost)
    switch g.state {
    case .began: dragFrom = p
    case .changed:
      if let f = dragFrom { move(to: rect.offsetBy(dx: p.x - f.x, dy: p.y - f.y)); dragFrom = p }
    default: dragFrom = nil
    }
  }
}

extension QuillCanvasView {
  func setZoomWindow(_ on: Bool) {
    if on {
      guard zoomWriter == nil, bounds.width > 1 else { return }
      let z = ZoomWriter(owner: self)
      zoomWriter = z
      z.attach()
      keyboardInset = z.pad.frame.height
      zoomPan.isEnabled = true
    } else {
      zoomWriter?.detach()
      zoomWriter = nil
      keyboardInset = 0
      zoomPan.isEnabled = false
    }
    refreshZoomInset()
  }

  @objc func onZoomPan(_ g: UIPanGestureRecognizer) { zoomWriter?.drag(g) }
}

// MARK: - Pinching

/// A pinch moves the pages with Core Animation and the ink with Metal, and the two reach the
/// screen at different moments: the writing lagged behind the page and ran off its edge. So
/// during a pinch the ink is a picture on each page, and they can't come apart.
extension QuillCanvasView {
  /// As sharp as the screen at the page width (the pictures are what you see while the page moves), within reason.
  private func pictureScale(_ f: CGRect) -> CGFloat {
    let screen = window?.screen.scale ?? UIScreen.main.scale
    // Exactly screen-sharp at the page width. Bigger pictures took long enough to draw to stall a scroll.
    let k = min(3, max(2, currentFit() * screen))
    // A very tall page (a long scan) at that sharpness would be a picture of tens of megabytes, times every page nearby.
    return min(k, max(1, (5_000_000 / max(1, f.width * f.height)).squareRoot()))
  }

  /// One page picture or patch is drawn at a time. Several at once (each scroll, zoom and save asked for
  /// its own) fought over the processor and could hold hundreds of megabytes between them.
  static let pictureQueue = DispatchQueue(label: "quill.ink.pictures", qos: .utility)
  static let liveQueue = DispatchQueue(label: "quill.ink.live", qos: .userInitiated)

  /// The picture page `i` already has, when new strokes on top are all it's missing.
  private func pictureBase(_ i: Int, scale k: CGFloat) -> (seq: UInt32, image: CGImage)? {
    guard let pic = inkPictures[specs[i].id], let image = pic.image, document.onlyAdded(inkArea(i), since: pic.version) else { return nil }
    // Only a picture with exactly the pixels a new one would have: it's copied dot for dot, so adding to it
    // again and again never softens it. (Made at another sharpness, it's drawn from nothing instead.)
    let want = inkArea(i).width * k
    guard image.width == Int(want.rounded(.up)) || image.width == Int(want.rounded()) else { return nil }
    return (pic.seq, image)
  }

  /// A page's ink picture: the old one with the new strokes added when that's enough (writing a line no
  /// longer means drawing the whole page again), otherwise from nothing.
  private func makePicture(_ strokes: [InkStroke], base: (seq: UInt32, image: CGImage)?, page f: CGRect, scale k: CGFloat) -> CGImage? {
    guard let base else { return inkPicture(strokes, page: f, scale: k) }
    let fresh = strokes.filter { $0.seq > base.seq && $0.bounds.intersects(f) }
    if fresh.isEmpty { return base.image }
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = k
    fmt.opaque = false
    return UIGraphicsImageRenderer(size: f.size, format: fmt).image { c in
      c.cgContext.interpolationQuality = .none
      UIImage(cgImage: base.image, scale: k, orientation: .up).draw(at: .zero)
      c.cgContext.interpolationQuality = .default
      InkRaster.draw(fresh, rect: f, in: c.cgContext)
    }.cgImage
  }

  /// As sharp as the screen, but never a picture big enough to cost the app its memory.
  private func patchDensity(_ rect: CGRect, zoom z: CGFloat) -> CGFloat {
    let screen = window?.screen.scale ?? UIScreen.main.scale
    let side = 6144 / max(1, max(rect.width, rect.height))
    let area = (16_000_000 / max(1, rect.width * rect.height)).squareRoot()
    return min(z * screen, side, area)
  }

  private func inkPicture(_ strokes: [InkStroke], page f: CGRect, scale k: CGFloat) -> CGImage? {
    let fmt = UIGraphicsImageRendererFormat()
    fmt.scale = k
    fmt.opaque = false
    let inside = strokes.filter { $0.bounds.intersects(f) }
    if inside.isEmpty { return nil }
    return UIGraphicsImageRenderer(size: f.size, format: fmt).image { InkRaster.draw(inside, rect: f, in: $0.cgContext) }.cgImage
  }

  private func nearPages(_ reach: Int = 3) -> ClosedRange<Int>? {
    guard !frames.isEmpty else { return nil }
    let i = currentPage()
    return max(0, i - reach)...min(frames.count - 1, i + reach)
  }

  private func trimInkPictures() {
    guard let wide = nearPages(4) else { return }
    let keep = Set(wide.compactMap { $0 < specs.count ? specs[$0].id : nil })
    for id in inkPictures.keys where !keep.contains(id) { inkPictures[id] = nil }
  }

  private func pictureIsCurrent(_ i: Int) -> Bool {
    guard let pic = inkPictures[specs[i].id] else { return false }
    return !document.changed(inkArea(i), since: pic.version)
  }

  /// Keeps the pictures ready, so a pinch starts without a pause: after each save, on opening a note
  /// and on reaching a new page. Only pages whose own ink changed are redone.
  func refreshInkPictures() {
    guard let near = nearPages(), !zoomPreviewing else { return }
    trimInkPictures()
    // The pages either side of this one get their triangles ready; further off they'd only fill the memory.
    if let close = nearPages(1) { ink.prepare(document.strokes.filter { s in close.contains { inkArea($0).intersects(s.bounds) } }) }
    pictureRun += 1
    let run = pictureRun
    let version = document.version, seq = document.topSeq
    let jobs = near.filter { $0 < specs.count && !pictureIsCurrent($0) }.map { i -> (String, CGRect, CGFloat, (seq: UInt32, image: CGImage)?) in
      let k = pictureScale(inkArea(i))
      return (specs[i].id, inkArea(i), k, pictureBase(i, scale: k))
    }
    if jobs.isEmpty { return }
    let strokes = document.strokes.filter { !$0.lifted }
    QuillCanvasView.pictureQueue.async { [weak self] in
      for (id, f, k, base) in jobs {
        // A newer round makes this one pointless.
        var live = false
        DispatchQueue.main.sync { live = self?.pictureRun == run }
        guard live, let self else { return }
        let image = autoreleasepool { self.makePicture(strokes, base: base, page: f, scale: k) }
        DispatchQueue.main.async {
          if !self.document.changed(f, since: version) { self.inkPictures[id] = (version, seq, image) }
        }
      }
    }
  }

  /// Soon after arriving on a page, but not for every page passed on the way.
  func refreshInkPicturesSoon() {
    pictureSoon?.cancel()
    let w = DispatchWorkItem { [weak self] in self?.refreshInkPictures() }
    pictureSoon = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: w)
  }

  /// What's on screen now, in page coordinates.
  private func visibleContent() -> CGRect { canvas.convert(canvas.bounds, to: pageHost) }

  /// A sharp picture of the ink on screen, at this zoom, made while nothing's happening. A pinch then
  /// starts looking exactly as it did, instead of a page-sized picture stretched (which looked jagged).
  func refreshInkPatch() {
    guard !zoomPreviewing, glide == nil, !frames.isEmpty, canvas.bounds.width > 1 else { return }
    let z = canvas.zoomScale
    let seen = visibleContent()
    if let p = inkPatch, abs(p.zoom - z) < z * 0.001, p.rect.contains(seen), !document.changed(p.rect, since: p.version) { return }
    // Zoomed in, the screen covers a small part of the page, so a patch well beyond it is still drawn at full
    // sharpness: moving around stays crisp instead of showing the softer page picture at the edges.
    let margin: CGFloat = z > max(0.01, currentFit()) * 2 ? 0.5 : 0.12
    let rect = seen.insetBy(dx: -seen.width * margin, dy: -seen.height * margin).integral
    let density = patchDensity(rect, zoom: z)
    patchRun += 1
    let run = patchRun, version = document.version
    let strokes = document.strokes.filter { !$0.lifted && $0.bounds.intersects(rect) }
    if strokes.isEmpty { inkPatch = (rect, z, version, nil); return }
    QuillCanvasView.pictureQueue.async { [weak self] in
      // Asked for again since (another scroll, another stroke): that one will draw it.
      var live = false
      DispatchQueue.main.sync { live = self?.patchRun == run }
      guard live else { return }
      let fmt = UIGraphicsImageRendererFormat()
      fmt.scale = density
      fmt.opaque = false
      let image = autoreleasepool {
        UIGraphicsImageRenderer(size: rect.size, format: fmt).image { InkRaster.draw(strokes, rect: rect, in: $0.cgContext) }.cgImage
      }
      DispatchQueue.main.async {
        guard let self, run == self.patchRun, !self.document.changed(rect, since: version) else { return }
        self.inkPatch = (rect, z, version, image)
      }
    }
  }

  /// The pictures for zooming are redrawn once writing has paused, not after every stroke, so they
  /// never take time from the stroke being written.
  func refreshAfterWriting() {
    writingIdle?.cancel()
    let w = DispatchWorkItem { [weak self] in
      guard let self else { return }
      if self.capture != nil || self.canvas.pencilDown { self.refreshAfterWriting(); return }
      self.refreshInkPictures()
      self.refreshInkPatch()
    }
    writingIdle = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: w)
  }

  /// While panning zoomed in, keep the sharp patch centred on what's on screen, so the ink stays crisp
  /// instead of the softer page picture. The patch is drawn just off the main thread and shown the moment
  /// it's ready, so a fast flick is briefly soft in a new spot and sharpens as soon as it's drawn.
  func followPatch() {
    guard zoomPreviewing, glide == nil, !canvas.isZooming, !frames.isEmpty else { return }
    let z = canvas.zoomScale
    guard z > max(0.01, currentFit()) * 2 else { return }    // only once zoomed in, where the pictures look soft
    let seen = visibleContent()
    // Still well inside the patch we have, at this zoom: nothing to do.
    if let p = inkPatch, p.image != nil, abs(p.zoom - z) < z * 0.01,
       p.rect.insetBy(dx: seen.width * 0.12, dy: seen.height * 0.12).contains(seen) { return }
    if patchFollowing { return }                             // one at a time
    // Half a view each way: sharp all the way out at full zoom. (A whole view each way was a picture
    // nine screens big, drawn again and again as the page moved.)
    let rect = seen.insetBy(dx: -seen.width * 0.5, dy: -seen.height * 0.5).integral
    let density = patchDensity(rect, zoom: z)
    patchRun += 1
    let run = patchRun, version = document.version
    let strokes = document.strokes.filter { !$0.lifted && $0.bounds.intersects(rect) }
    patchFollowing = true
    QuillCanvasView.liveQueue.async { [weak self] in
      let image: CGImage? = strokes.isEmpty ? nil : autoreleasepool {
        let fmt = UIGraphicsImageRendererFormat(); fmt.scale = density; fmt.opaque = false
        return UIGraphicsImageRenderer(size: rect.size, format: fmt).image { InkRaster.draw(strokes, rect: rect, in: $0.cgContext) }.cgImage
      }
      DispatchQueue.main.async {
        guard let self else { return }
        self.patchFollowing = false
        guard run == self.patchRun, self.zoomPreviewing, !self.document.changed(rect, since: version) else { return }
        self.inkPatch = (rect, z, version, image)
        self.showPatch()
        self.followPatch()      // catch up if the pan has moved on
      }
    }
  }

  func refreshInkPatchSoon() {
    patchSoon?.cancel()
    let w = DispatchWorkItem { [weak self] in self?.refreshInkPatch() }
    patchSoon = w
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.2, execute: w)
  }

  func showPatch() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    guard let p = inkPatch, let image = p.image, abs(p.zoom - canvas.zoomScale) < p.zoom * 0.01,
          !document.changed(p.rect, since: p.version) else {
      patchLayer.isHidden = true
      inkLowView.layer.mask = nil
      return
    }
    patchLayer.frame = p.rect
    patchLayer.contents = image
    patchLayer.isHidden = false
    let hole = CAShapeLayer()
    let path = UIBezierPath(rect: inkLowView.bounds)
    path.append(UIBezierPath(rect: p.rect))
    hole.path = path.cgPath
    hole.fillRule = .evenOdd
    inkLowView.layer.mask = hole
    GestureLog.add("sharp picture used")
  }

  private func hidePatch() {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    patchLayer.isHidden = true
    patchLayer.contents = nil
    inkLowView.layer.mask = nil
    CATransaction.commit()
  }

  /// After a pinch: glides back to the page width if it ended near it or smaller, and back from
  /// too far in. Driven frame by frame, so the pages, the pictures and everything on them stay together.
  func settleZoom() -> Bool {
    guard glide == nil, !canvas.isDragging, !canvas.isZooming else { return false }
    let f = currentFit(), z = canvas.zoomScale
    let target: CGFloat
    if z < f * 1.08 && abs(z - f) > f * 0.003 { target = f }
    else if z > f * zoomReach { target = f * zoomReach }
    else { return false }
    let mid = CGPoint(x: canvas.bounds.width / 2, y: canvas.bounds.height / 2)
    let off0 = canvas.contentOffset
    let cp0 = CGPoint(x: (off0.x + mid.x) / z, y: (off0.y + mid.y) / z)
    let content = CGSize(width: canvas.contentSize.width / z, height: canvas.contentSize.height / z)
    let size1 = CGSize(width: content.width * target, height: content.height * target)
    let padX = max(0, (canvas.bounds.width - size1.width) / 2)
    let top = canvas.contentInset.top, bottom = canvas.contentInset.bottom
    var off1 = CGPoint(x: cp0.x * target - mid.x, y: cp0.y * target - mid.y)
    off1.x = min(max(off1.x, -padX), max(-padX, size1.width - canvas.bounds.width + padX))
    off1.y = min(max(off1.y, -top), max(-top, size1.height - canvas.bounds.height + bottom))
    let cp1 = CGPoint(x: (off1.x + mid.x) / target, y: (off1.y + mid.y) / target)
    GestureLog.add("glide to \(Int(target / f * 100))%")
    glide = ZoomGlide(duration: 0.32, step: { [weak self] e in
      guard let self else { return }
      let zz = z + (target - z) * e
      let cp = CGPoint(x: cp0.x + (cp1.x - cp0.x) * e, y: cp0.y + (cp1.y - cp0.y) * e)
      self.canvas.setZoomScale(zz, animated: false)
      self.canvas.contentOffset = CGPoint(x: cp.x * zz - mid.x, y: cp.y * zz - mid.y)
    }, done: { [weak self] in
      guard let self else { return }
      self.glide = nil
      self.updateTextScale()
      self.pinchEnded()
    })
    return true
  }

  func stopGlide() {
    guard let g = glide else { return }
    g.stop()
    glide = nil
  }

  /// Puts each nearby page's ink on the page as a picture. What's on screen is made this instant; the
  /// rest follow without holding anything up. Pages that have gone far away give theirs back.
  /// `wait`: false while the page is already moving, when nothing may hold a frame up.
  private func showPagePictures(_ near: ClosedRange<Int>, wait: Bool = true) {
    let version = document.version, seq = document.topSeq
    var strokes: [InkStroke]?
    func all() -> [InkStroke] {
      if let s = strokes { return s }
      let s = document.strokes.filter { !$0.lifted }
      strokes = s
      return s
    }
    let visibleArea = canvas.convert(canvas.bounds, to: pageHost)
    var later: [(Int, String, CGRect, CGFloat, (seq: UInt32, image: CGImage)?)] = []
    for i in near where i < pageViewList.count && i < specs.count {
      let id = specs[i].id
      if !pictureIsCurrent(i) {
        let k = pictureScale(inkArea(i))
        let base = pictureBase(i, scale: k)
        // A full page that has to be drawn from nothing (something was just rubbed out or moved) takes long
        // enough to hold up the start of the pinch. Its last picture stands in for the moment it takes to
        // draw the new one off the main thread.
        let area = inkArea(i)
        let slow = base == nil && inkPictures[id]?.image != nil && all().reduce(0) { $0 + ($1.bounds.intersects(area) ? 1 : 0) } > 300
        if wait && !slow && frames[i].intersects(visibleArea) {
          inkPictures[id] = (version, seq, makePicture(all(), base: base, page: inkArea(i), scale: k))
        } else if !picturesInFlight.contains(id) {
          picturesInFlight.insert(id)
          later.append((i, id, inkArea(i), k, base))
        }
      }
      pageViewList[i].showInk(inkPictures[id]?.image, in: inkLowView, grow: pageGap / 2)
    }
    for i in pageViewList.indices where i < near.lowerBound - 1 || i > near.upperBound + 1 { pageViewList[i].showInk(nil, in: inkLowView) }
    if later.isEmpty { return }
    let list = all()
    QuillCanvasView.liveQueue.async { [weak self] in
      for (i, id, f, k, base) in later {
        guard let self else { return }
        let image = autoreleasepool { self.makePicture(list, base: base, page: f, scale: k) }
        DispatchQueue.main.async {
          self.picturesInFlight.remove(id)
          guard i < self.specs.count, self.specs[i].id == id, !self.document.changed(f, since: version) else { return }
          self.inkPictures[id] = (version, seq, image)
          if self.zoomPreviewing, i < self.pageViewList.count { self.pageViewList[i].showInk(image, in: self.inkLowView, grow: self.pageGap / 2) }
        }
      }
    }
  }

  /// The page being looked at changed while the pictures are up (a long scroll): the pages now
  /// coming into view get theirs.
  func extendPagePictures() {
    guard zoomPreviewing, let near = nearPages() else { return }
    trimInkPictures()
    showPagePictures(near, wait: false)
  }

  /// The page is about to move (a drag, or a jump to another page). In the tethered style the ink rides
  /// on the pages as pictures, exactly as in a pinch, so it can never lag behind or drift off them.
  /// Returns false when that can't be used (writing is going on): the caller falls back to the moving picture.
  /// Every page on screen already has an up-to-date picture of its ink.
  private func visiblePicturesReady() -> Bool {
    let seen = canvas.convert(canvas.bounds, to: pageHost)
    for i in frames.indices where i < specs.count && i < pageViewList.count && frames[i].intersects(seen) {
      if !pictureIsCurrent(i) { return false }
    }
    return true
  }

  func moveBegan() -> Bool {
    guard tethered, capture == nil, !canvas.pencilDown else { return false }
    if !zoomPreviewing {
      // Right after writing the pictures are out of date, and drawing them now would hold up the start of
      // the scroll. This time the moving picture carries the ink, and the pictures are made meanwhile.
      guard visiblePicturesReady() else {
        GestureLog.add("scroll start: pictures not ready, moving picture")
        refreshInkPictures()
        return false
      }
      pinchBegan()
      if zoomPreviewing { GestureLog.add("scroll start"); GestureLog.watching = true }
    }
    return zoomPreviewing
  }

  func pinchBegan() {
    guard !zoomPreviewing, let near = nearPages() else { return }
    let began = CACurrentMediaTime()
    defer { GestureLog.add("pinch setup \(Int((CACurrentMediaTime() - began) * 1000)) ms") }
    trimInkPictures()
    pictureRun += 1
    zoomPreviewing = true
    showPagePictures(near)
    showPatch()
    ink.dropPlate()
    ink.blank()
  }

  /// `now`: writing has started, so it ends this instant instead of waiting for the page to settle.
  func pinchEnded(now: Bool = false) {
    guard zoomPreviewing else { return }
    if now { stopGlide() }
    // A pinch usually ends still sliding or with a finger down. The pictures stay on the pages until
    // everything has come to rest, because they can't come apart from them.
    if !now && (glide != nil || canvas.isZooming || canvas.isZoomBouncing || canvas.isDragging || canvas.isDecelerating) {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self] in self?.pinchEnded() }
      return
    }
    zoomPreviewing = false
    GestureLog.watching = false
    GestureLog.add("at rest, ink back")
    refreshZoomInset()     // places the ink for where the pinch ended
    // The pictures go once the sharp ink is on the screen (with a limit, in case that's never reported).
    let clear = { [weak self] in
      guard let self, !self.zoomPreviewing else { return }
      self.pageViewList.forEach { $0.showInk(nil, in: self.inkLowView) }
      self.hidePatch()
      self.refreshInkPatchSoon()
    }
    ink.resume(onShown: clear)
    let g = ink.showGeneration
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
      guard let self, !self.zoomPreviewing else { return }
      if g == self.ink.showGeneration && !self.ink.paused { self.ink.reveal() }
      clear()
    }
  }
}

/// Runs a short eased change once per screen update.
final class ZoomGlide {
  private var link: CADisplayLink?
  private let start = CACurrentMediaTime()
  private let duration: CFTimeInterval
  private let step: (CGFloat) -> Void
  private let done: () -> Void

  init(duration: CFTimeInterval, step: @escaping (CGFloat) -> Void, done: @escaping () -> Void) {
    self.duration = duration
    self.step = step
    self.done = done
    let l = CADisplayLink(target: self, selector: #selector(tick))
    l.add(to: .main, forMode: .common)
    link = l
  }

  @objc private func tick() {
    let t = min(1, (CACurrentMediaTime() - start) / duration)
    let e = 1 - pow(1 - t, 3)
    step(CGFloat(e))
    if t >= 1 {
      stop()
      done()
    }
  }

  func stop() {
    link?.invalidate()
    link = nil
  }
}

// MARK: - The zoom log

/// What happened to gestures, kept on the iPad, so a bad zoom can be looked at instead of guessed at.
/// Only times and event names; nothing that's written. Settings > Share zoom report sends it.
enum GestureLog {
  private static var lines: [String] = []
  private static var saving = false
  private static var link: CADisplayLink?
  private static let ticker = Ticker()
  private static var lastTick: CFTimeInterval = 0
  private static let started = CACurrentMediaTime()

  static var path: String {
    let d = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    return d.appendingPathComponent("quill-gesture.log").path
  }

  static func add(_ s: String) {
    lines.append(String(format: "%8.2f  ", CACurrentMediaTime() - started) + s)
    if lines.count > 1500 { lines.removeFirst(300) }
    if saving { return }
    saving = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      saving = false
      let text = lines.joined(separator: "\n") + "\n"
      let to = path
      DispatchQueue.global(qos: .utility).async { try? text.write(toFile: to, atomically: true, encoding: .utf8) }
    }
  }

  /// Notes every time the app stops answering for more than half a second while it's in use, so a freeze
  /// shows up in the report next to what was going on just before it.
  private static var watchingStalls = false
  static func watchStalls() {
    if watchingStalls { return }
    watchingStalls = true
    let q = DispatchQueue(label: "quill.stalls", qos: .utility)
    func ping() {
      q.asyncAfter(deadline: .now() + 0.5) {
        let sent = CACurrentMediaTime()
        DispatchQueue.main.async {
          let late = CACurrentMediaTime() - sent
          // In the background the app is paused, which isn't a freeze.
          if late > 0.5 && late < 60 && UIApplication.shared.applicationState == .active { add(String(format: "app stalled %.1f s", late)) }
          ping()
        }
      }
    }
    ping()
  }

  /// While a pinch runs, notes any screen update that came late.
  static var watching = false {
    didSet {
      link?.invalidate()
      link = nil
      guard watching else { return }
      lastTick = 0
      let l = CADisplayLink(target: ticker, selector: #selector(Ticker.tick(_:)))
      l.add(to: .main, forMode: .common)
      link = l
    }
  }

  private final class Ticker: NSObject {
    @objc func tick(_ l: CADisplayLink) {
      if GestureLog.lastTick > 0 {
        let gap = (l.timestamp - GestureLog.lastTick) * 1000
        if gap > 34 { GestureLog.add("slow frame \(Int(gap)) ms") }
      }
      GestureLog.lastTick = l.timestamp
    }
  }
}

// MARK: - The colour wheel

/// Apple's colour picker, answering with a hex colour (empty if closed without one).
final class ColorPick: NSObject, UIColorPickerViewControllerDelegate {
  static var current: ColorPick?
  private let done: (String) -> Void
  private var picked = ""

  init(done: @escaping (String) -> Void) { self.done = done }

  static func show(start: String, from vc: UIViewController, done: @escaping (String) -> Void) {
    let session = ColorPick(done: done)
    current = session
    let p = UIColorPickerViewController()
    p.selectedColor = UIColor(hex: start)
    p.supportsAlpha = false
    p.delegate = session
    vc.present(p, animated: true)
  }

  func colorPickerViewControllerDidSelectColor(_ c: UIColorPickerViewController) {
    let rgb = c.selectedColor.inkRGB
    picked = String(format: "#%02X%02X%02X", rgb & 255, rgb >> 8 & 255, rgb >> 16 & 255)
  }

  func colorPickerViewControllerDidFinish(_ c: UIColorPickerViewController) {
    done(picked)
    ColorPick.current = nil
  }
}
