// couchship-media: four frames of a video for the window,
// with the system's own AVFoundation — nothing for the person to install.
//
//   couchship-media frames <video> <out folder>
//
// Writes 1.jpg … 4.jpg (at 10%, 35%, 60%, 85% of the video, longest side at most 1280) and exits 0;
// exits 1 when the video can't be read.

import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 4, args[1] == "frames" else {
    FileHandle.standardError.write(Data("usage: couchship-media frames <video> <out folder>\n".utf8))
    exit(2)
}
let video = URL(fileURLWithPath: args[2])
let out = URL(fileURLWithPath: args[3], isDirectory: true)

let asset = AVURLAsset(url: video)
let done = DispatchSemaphore(value: 0)
nonisolated(unsafe) var failed = false
Task.detached {
    do {
        let duration = try await asset.load(.duration)
        let seconds = CMTimeGetSeconds(duration)
        guard seconds.isFinite, seconds > 0 else { failed = true; done.signal(); return }
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 1280, height: 1280)
        gen.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
        gen.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        for (i, f) in [0.10, 0.35, 0.60, 0.85].enumerated() {
            let (img, _) = try await gen.image(at: CMTime(seconds: seconds * f, preferredTimescale: 600))
            let url = out.appendingPathComponent("\(i + 1).jpg") as CFURL
            guard let dest = CGImageDestinationCreateWithURL(url, UTType.jpeg.identifier as CFString, 1, nil) else { throw CocoaError(.fileWriteUnknown) }
            CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
            guard CGImageDestinationFinalize(dest) else { throw CocoaError(.fileWriteUnknown) }
        }
    } catch {
        FileHandle.standardError.write(Data("couchship-media: \(error)\n".utf8))
        failed = true
    }
    done.signal()
}
done.wait()
exit(failed ? 1 : 0)
