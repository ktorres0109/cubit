import AppKit

let args = CommandLine.arguments
if args.count != 4 || Int32(args[3]) == nil { exit(2) }
let parent: Int32 = Int32(args[3])!
let ardia = args[1]
let stateFile = args[2]
let idleLimit: TimeInterval = 45

func call(_ method: String, _ params: [String: Any]) -> [String: Any]? {
  let task = Process()
  let out = Pipe()
  let json = (try? JSONSerialization.data(withJSONObject: params)) ?? Data("{}".utf8)
  task.executableURL = URL(fileURLWithPath: ardia)
  task.arguments = ["call", method, "--params", String(decoding: json, as: UTF8.self), "--json"]
  task.standardOutput = out
  task.standardError = FileHandle.nullDevice
  guard (try? task.run()) != nil else { return nil }
  let data = out.fileHandleForReading.readDataToEndOfFile()
  task.waitUntilExit()
  guard task.terminationStatus == 0 else { return nil }
  return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
}

final class ClickImage: NSImageView {
  var onClick: (() -> Void)?
  override func mouseDown(with event: NSEvent) { onClick?() }
  override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }
  override var mouseDownCanMoveWindow: Bool { false }
}

final class Preview: NSObject {
  let panel: NSPanel
  let image = ClickImage()
  let title = NSTextField(labelWithString: "Claude is working")
  let openButton = NSButton(title: "Open Tab", target: nil, action: nil)
  var tab = ""
  var busy = false

  override init() {
    let size = NSSize(width: 360, height: 250)
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    panel = NSPanel(
      contentRect: NSRect(x: screen.maxX - size.width - 16, y: screen.minY + 16, width: size.width, height: size.height),
      styleMask: [.nonactivatingPanel, .titled, .closable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    super.init()
    panel.level = .floating
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
    panel.hidesOnDeactivate = false
    panel.isMovableByWindowBackground = true
    panel.titlebarAppearsTransparent = true
    panel.titleVisibility = .hidden
    panel.setFrameAutosaveName("CubitClaudePreview")
    let content = NSView(frame: NSRect(origin: .zero, size: panel.frame.size))
    title.font = .systemFont(ofSize: 12, weight: .semibold)
    title.lineBreakMode = .byTruncatingTail
    if let minimize = panel.standardWindowButton(.miniaturizeButton), let zoom = panel.standardWindowButton(.zoomButton) {
      zoom.setFrameOrigin(minimize.frame.origin)
      minimize.isHidden = true
    }
    openButton.bezelStyle = .inline
    openButton.controlSize = .small
    openButton.font = .systemFont(ofSize: 11, weight: .semibold)
    openButton.target = self
    openButton.action = #selector(openTabPressed)
    openButton.sizeToFit()
    openButton.frame.origin = NSPoint(x: content.bounds.width - openButton.frame.width - 10, y: content.bounds.height - 26)
    openButton.autoresizingMask = [.minXMargin, .minYMargin]
    title.frame = NSRect(x: 58, y: content.bounds.height - 24, width: openButton.frame.minX - 66, height: 16)
    title.autoresizingMask = [.width, .minYMargin]
    image.frame = NSRect(x: 6, y: 6, width: content.bounds.width - 12, height: content.bounds.height - 36)
    image.autoresizingMask = [.width, .height]
    image.imageScaling = .scaleProportionallyUpOrDown
    image.onClick = { [weak self] in self?.openTab() }
    content.addSubview(title)
    content.addSubview(openButton)
    content.addSubview(image)
    panel.contentView = content
    NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: panel, queue: .main) { _ in exit(3) }
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
    tick()
  }

  @objc func openTabPressed() { openTab() }

  func openTab() {
    let id = tab
    DispatchQueue.global().async {
      _ = call("activate_tab", ["tab": id])
      DispatchQueue.main.async {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.ardia.browser").first?.activate()
      }
    }
  }

  func tick() {
    if kill(parent, 0) != 0 { exit(0) }
    guard let attributes = try? FileManager.default.attributesOfItem(atPath: stateFile),
      let touched = attributes[.modificationDate] as? Date,
      Date().timeIntervalSince(touched) < idleLimit,
      let id = try? String(contentsOfFile: stateFile, encoding: .utf8), !id.isEmpty
    else { exit(0) }
    if busy { return }
    busy = true
    tab = id
    let frontmost = NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.ardia.browser"
    DispatchQueue.global().async {
      guard let info = call("tabs.get", ["tab": id]), let window = info["window"] as? String else { exit(0) }
      let watching = frontmost && (call("windows.get", ["window": window])?["activeTab"] as? String) == id
      let shot = watching ? nil : call("tabs.screenshot", ["tab": id, "quality": 40])?["data"] as? String
      DispatchQueue.main.async {
        self.busy = false
        if watching {
          self.panel.orderOut(nil)
          return
        }
        self.title.stringValue = "Claude: \(info["title"] as? String ?? "")"
        if let shot, let data = Data(base64Encoded: shot) { self.image.image = NSImage(data: data) }
        if !self.panel.isVisible { self.panel.orderFrontRegardless() }
      }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let preview = Preview()
app.run()
