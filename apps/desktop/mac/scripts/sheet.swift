// Lays screenshots side by side on one sheet, scaled down, for reviewing: `sheet out.png scale a.png b.png …`.
import AppKit
let a = Array(CommandLine.arguments.dropFirst())
let out = a[0], scale = CGFloat(Double(a[1]) ?? 0.5)
let imgs = a.dropFirst(2).compactMap { NSImage(contentsOfFile: $0).flatMap { $0.representations.first as? NSBitmapImageRep } }
let w = imgs.reduce(0) { $0 + CGFloat($1.pixelsWide) * scale + 20 }
let h = (imgs.map { CGFloat($0.pixelsHigh) }.max() ?? 0) * scale
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(w), pixelsHigh: Int(h), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
NSColor(white: 0.5, alpha: 1).setFill(); NSRect(x: 0, y: 0, width: w, height: h).fill()
var x: CGFloat = 0
for i in imgs { let iw = CGFloat(i.pixelsWide) * scale, ih = CGFloat(i.pixelsHigh) * scale; i.draw(in: NSRect(x: x, y: h - ih, width: iw, height: ih)); x += iw + 20 }
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
