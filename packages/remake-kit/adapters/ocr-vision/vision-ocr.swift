// popost text reader for macOS (POPOST_OCR_CMD), built on Apple's Vision framework: no download, no account, no cost.
//
//   vision-ocr <list.json> <out.json>
//
// list.json: [{"frame": 120, "file": "/abs/000120.jpg"}]
// out.json:  [{"frame": 120, "lines": [{"text": "...", "confidence": 0.97, "box": [x, y, w, h]}]}]
// box: fractions of the frame (0 to 1), x, y = its top left corner (the contract of skills/popost/references/own-services.md).
// Exit 0 when out.json is complete; otherwise one sentence on stderr and exit 1.
import AppKit
import Foundation
import Vision

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count >= 3 else { fail("usage: vision-ocr <list.json> <out.json>") }
guard let listData = FileManager.default.contents(atPath: args[1]),
  let list = try? JSONSerialization.jsonObject(with: listData) as? [[String: Any]]
else { fail("cannot read \(args[1])") }

// Vietnamese first (the toolkit's main market), then English; RK_OCR_LANGS (Vision codes, comma separated, such as
// "zh-Hans,en-US") replaces them, as rk localize does for a version in another language. Only languages this macOS
// supports are asked for.
let fromEnv = (ProcessInfo.processInfo.environment["RK_OCR_LANGS"] ?? "")
  .split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
let wanted = fromEnv.isEmpty ? ["vi-VN", "en-US"] : fromEnv

var out: [[String: Any]] = []
for item in list {
  guard let frame = item["frame"] as? Int, let file = item["file"] as? String else { continue }
  guard let img = NSImage(contentsOfFile: file),
    let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil)
  else { fail("cannot open \(file)") }
  let req = VNRecognizeTextRequest()
  req.recognitionLevel = .accurate
  req.usesLanguageCorrection = true
  if let supported = try? req.supportedRecognitionLanguages() {
    let langs = wanted.filter { supported.contains($0) }
    if !langs.isEmpty { req.recognitionLanguages = langs }
  }
  do {
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
  } catch {
    fail("vision failed on \(file): \(error)")
  }
  var lines: [[String: Any]] = []
  for obs in req.results ?? [] {
    guard let cand = obs.topCandidates(1).first else { continue }
    let b = obs.boundingBox  // Vision: origin at the bottom left
    lines.append([
      "text": cand.string,
      "confidence": Double(cand.confidence),
      "box": [Double(b.minX), Double(1 - b.maxY), Double(b.width), Double(b.height)],
    ])
  }
  out.append(["frame": frame, "lines": lines])
}
guard let data = try? JSONSerialization.data(withJSONObject: out, options: []) else { fail("cannot encode the result") }
if !FileManager.default.createFile(atPath: args[2], contents: data) { fail("cannot write \(args[2])") }
exit(0)
