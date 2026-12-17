// mine: the program inside every app Cubit makes from a website. It owns the Dock icon and the running dot,
// and asks Cubit to show the site's window. Cubit quits it when that window closes.
import AppKit

let info = Bundle.main.infoDictionary ?? [:]
let site = info["CubitAppID"] as? String ?? ""
let browser = info["CubitBundleID"] as? String ?? "com.ardia.browser"

final class Launcher: NSObject, NSApplicationDelegate {
    var asked = Date.distantPast
    var quiet = CommandLine.arguments.contains("--quiet")

    var cubit: NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: browser).first
    }

    func send(_ verb: String, activates: Bool, then: (() -> Void)? = nil) {
        guard let id = site.addingPercentEncoding(withAllowedCharacters: .alphanumerics),
              let link = URL(string: "cubit-app://\(verb)/\(id)"),
              let home = cubit?.bundleURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: browser)
        else { then?(); return }
        let setup = NSWorkspace.OpenConfiguration()
        setup.activates = activates
        NSWorkspace.shared.open([link], withApplicationAt: home, configuration: setup) { _, _ in
            DispatchQueue.main.async { then?() }
        }
    }

    func show() {
        guard Date().timeIntervalSince(asked) > 0.7 else { return }
        asked = Date()
        send("open", activates: true)
    }

    func applicationDidFinishLaunching(_: Notification) {
        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main
        ) { note in
            let gone = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            if gone?.bundleIdentifier == browser { exit(0) }
        }
        if !quiet { show() }
    }

    func applicationDidBecomeActive(_: Notification) {
        if quiet { quiet = false } else { show() }
    }

    func applicationShouldHandleReopen(_: NSApplication, hasVisibleWindows _: Bool) -> Bool {
        quiet = false
        show()
        return false
    }

    func applicationShouldTerminate(_ app: NSApplication) -> NSApplication.TerminateReply {
        guard cubit != nil else { return .terminateNow }
        send("close", activates: false) { app.reply(toApplicationShouldTerminate: true) }
        return .terminateLater
    }
}

let app = NSApplication.shared
let launcher = Launcher()
app.delegate = launcher
app.setActivationPolicy(.regular)
let menu = NSMenu()
let first = NSMenuItem()
first.submenu = NSMenu()
first.submenu?.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
menu.addItem(first)
app.mainMenu = menu
app.run()
