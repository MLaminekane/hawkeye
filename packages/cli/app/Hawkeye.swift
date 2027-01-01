import AppKit
// The Mac dashboard uses private pipes to the verified engine.
import LocalAuthentication
import WebKit

/// The same folder as the one the server calls home.
let home = URL(
  fileURLWithPath: ProcessInfo.processInfo.environment["HOME"] ?? NSHomeDirectory(),
  isDirectory: true)

func setting(_ name: String) -> String? {
  Bundle.main.object(forInfoDictionaryKey: name) as? String
}

/// What the last window left. A test gives its own on the command line, and never reads those of the person.
func remembered(_ key: String) -> String? {
  #if SELFTEST
    return UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)[key] as? String
  #else
    return UserDefaults.standard.string(forKey: key)
  #endif
}

enum Answer {
  case page(URL)
  case failed(String)
}

final class Server {
  private var pending = [Int: Reply]()
  private var serial = 0
  var event: ((Frame) -> Void)?
  private let writer = DispatchQueue(label: "ai.hawkeye.requests")

  func request(
    path: String, method: String = "GET", project: String = "", body: String = "",
    reply: @escaping Reply
  ) {
    guard !stopping, process.isRunning else { return reply(nil) }
    serial += 1
    let id = serial
    let frame: Frame = ["id": id, "path": path, "method": method, "project": project, "body": body]
    guard var data = try? JSONSerialization.data(withJSONObject: frame) else { return reply(nil) }
    data.append(10)
    pending[id] = reply
    writer.async { [weak self, input, data] in
      do { try input.fileHandleForWriting.write(contentsOf: data) } catch {
        DispatchQueue.main.async { [weak self] in self?.pending.removeValue(forKey: id)?(nil) }
      }
    }
  }

  private let process = Process()
  private let input = Pipe()
  private let output = Pipe()
  private let errors = Pipe()
  private var heard = Data()
  private var complaint = ""
  private var answered = false
  private var stopping = false

  /// `answer` comes once. `ended` comes when a server that worked stops by itself. Both on the main thread.
  func start(in folder: URL, answer: @escaping (Answer) -> Void, ended: @escaping (String) -> Void)
  {
    guard let node = setting("HawkeyeNode"), let entry = setting("HawkeyeEntry") else {
      return answer(.failed("This copy of the application has no settings."))
    }
    guard verifiedRuntime(node: node, entry: entry) else {
      return answer(
        .failed(
          "Integrity check failed: Node or Hawkeye is not the one this application was installed with. If you updated it yourself, run `hawkeye app install` in your terminal. If you did not, find out what changed first."
        ))
    }
    var environment = ProcessInfo.processInfo.environment
    for key in ["NODE_OPTIONS", "NODE_PATH", "CLAUDE_PROJECT_DIR"] {
      environment.removeValue(forKey: key)
    }
    // An application does not get the PATH of a terminal, and kubectl or git would look absent.
    if let path = setting("HawkeyePath") { environment["PATH"] = path }
    if let home = setting("HawkeyeHome") { environment["HAWKEYE_HOME"] = home }
    process.executableURL = URL(fileURLWithPath: node)
    process.arguments = [entry, "serve", "--native"]
    process.currentDirectoryURL = folder
    process.environment = environment
    process.standardInput = input
    process.standardOutput = output
    process.standardError = errors

    let once: (Answer) -> Void = { [weak self] found in
      guard let self, !self.answered else { return }
      self.answered = true
      answer(found)
    }
    output.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil }
      DispatchQueue.main.async {
        guard let self, !self.stopping else { return }
        self.heard.append(data)
        while let end = self.heard.firstIndex(of: 10) {
          let line = self.heard[..<end]
          self.heard.removeSubrange(...end)
          guard let frame = try? JSONSerialization.jsonObject(with: line) as? Frame else {
            continue
          }
          if let id = frame["id"] as? Int {
            self.pending.removeValue(forKey: id)?(frame)
          } else if let update = frame["event"] as? Frame {
            self.event?(update)
          } else if frame["ready"] as? Bool == true {
            once(
              .page(
                frame["project"] is NSNull
                  ? dashboardURL.appendingPathComponent("projects") : dashboardURL))
          }
        }
      }
    }
    errors.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let text = String(decoding: handle.availableData, as: UTF8.self)
      if text.isEmpty { handle.readabilityHandler = nil }
      DispatchQueue.main.async {
        guard let self else { return }
        self.complaint = String((self.complaint + text).suffix(1500))
      }
    }
    process.terminationHandler = { [weak self] _ in
      // Its last words can arrive after its end.
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
        guard let self, !self.stopping else { return }
        self.stop()
        if self.answered { ended(self.complaint) } else { once(.failed(self.complaint)) }
      }
    }
    do { try process.run() } catch {
      once(.failed("\(node): \(error.localizedDescription)"))
    }
  }

  func stop() {
    stopping = true
    let callbacks = pending.values
    pending.removeAll()
    for reply in callbacks { reply(nil) }
    if process.isRunning { process.terminate() }
  }
}

final class App: NSObject, NSApplicationDelegate {
  private var window: NSWindow!
  var authentication: LAContext?
  var tasks = Set<ObjectIdentifier>()
  var web: WKWebView!
  var server: Server?
  private var origin: URL?
  private var title: NSKeyValueObservation?
  private var waiting = 0
  /// Page of a notification that was clicked before the server answered.
  private var wanted: URL?

  /// WebKit storage is ephemeral. Keep only the selected project and theme.
  private let kept = ["hawkeye-theme", "hawkeye-project"]

  func applicationDidFinishLaunching(_ notification: Notification) {
    let settings = WKWebViewConfiguration()
    settings.setURLSchemeHandler(self, forURLScheme: "hawkeye")
    settings.userContentController.addScriptMessageHandler(
      self, contentWorld: .page, name: "hawkeye")
    settings.websiteDataStore = .nonPersistent()
    if #available(macOS 14.0, *) {
      // A closed window still has to learn that an agent waits.
      settings.preferences.inactiveSchedulingPolicy = .none
    }
    web = WKWebView(frame: .zero, configuration: settings)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = true
    title = web.observe(\.title) { [weak self] web, _ in self?.count(web.title ?? "") }

    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1240, height: 840),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    window.title = "Hawkeye"
    window.minSize = NSSize(width: 380, height: 480)
    window.isReleasedWhenClosed = false
    window.contentView = web
    window.center()
    #if !SELFTEST
      window.setFrameAutosaveName("main")
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      allowNotices()
    #endif
    let saved = remembered("hawkeye-project").map {
      URL(fileURLWithPath: $0)
    }
    if let saved, saved != home, saved.path != "/",
      FileManager.default.fileExists(atPath: saved.appendingPathComponent(".hawkeye").path)
    {
      open(saved)
    } else {
      open(home)
    }
  }

  private func open(_ folder: URL) {
    authentication?.invalidate()
    authentication = nil
    server?.stop()
    let next = Server()
    server = next
    next.event = { [weak self] frame in
      self?.web.callAsyncJavaScript(
        "window.dispatchEvent(new CustomEvent('hawkeye-update', {detail: update}))",
        arguments: ["update": frame], in: nil, in: .page
      ) { _ in }
    }
    next.start(
      in: folder,
      answer: { [weak self] answer in
        switch answer {
        case .page(let url): self?.show(url)
        case .failed(let why): self?.failed("Hawkeye did not start", why)
        }
      },
      ended: { [weak self] why in self?.failed("Hawkeye stopped", why) })
  }

  private func show(_ link: URL) {
    origin = link
    let values = kept.reduce(into: [String: String]()) { all, key in
      all[key] = remembered(key)
    }
    let scripts = web.configuration.userContentController
    scripts.removeAllUserScripts()
    if let data = try? JSONSerialization.data(withJSONObject: values) {
      // Once: the page forgets a project whose folder is gone, and it must stay forgotten.
      scripts.addUserScript(
        WKUserScript(
          source: """
            if (!sessionStorage.getItem('restored')) {
              sessionStorage.setItem('restored', 'yes');
              for (const [key, value] of Object.entries(\(String(decoding: data, as: UTF8.self))))
                localStorage.setItem(key, value);
            }
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    web.load(URLRequest(url: wanted ?? link))
    wanted = nil
  }

  /// Only a page of this dashboard, whatever the notification says.
  func go(to page: String) {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    guard page.hasPrefix("/"), !page.hasPrefix("/api"),
      let url = URL(string: page, relativeTo: dashboardURL)?.absoluteURL,
      url.scheme == dashboardURL.scheme, url.host == dashboardURL.host
    else { return }
    if origin == nil { wanted = url } else { web.load(URLRequest(url: url)) }
  }

  private func failed(_ what: String, _ why: String) {
    #if SELFTEST
      print("\(what): \(why)")
      exit(1)
    #else
      let alert = NSAlert()
      alert.alertStyle = .warning
      alert.messageText = what
      alert.informativeText =
        (why.isEmpty ? "It gave no reason." : why)
        + "\n\nIf Hawkeye or Node moved since, install this application again: hawkeye app install"
      alert.addButton(withTitle: "Try again")
      alert.addButton(withTitle: "Quit")
      if alert.runModal() == .alertFirstButtonReturn {
        open(home)
      } else {
        NSApp.terminate(nil)
      }
    #endif
  }

  /// The page writes "(2) Hawkeye" when two requests wait.
  private func count(_ title: String) {
    let digits = title.hasPrefix("(") ? title.dropFirst().prefix { $0.isNumber } : ""
    let now = Int(digits) ?? 0
    NSApp.dockTile.badgeLabel = now > 0 ? String(now) : nil
    if now > waiting, !NSApp.isActive { NSApp.requestUserAttention(.informationalRequest) }
    waiting = now
  }

  private func keep(then done: @escaping () -> Void = {}) {
    guard origin != nil, let names = try? JSONEncoder().encode(kept) else { return done() }
    let script = "\(String(decoding: names, as: UTF8.self)).map((key) => localStorage.getItem(key))"
    web.evaluateJavaScript(script) { [kept] found, _ in
      #if !SELFTEST
        for (key, value) in zip(kept, (found as? [Any]) ?? []) {
          UserDefaults.standard.set(value as? String, forKey: key)
        }
      #endif
      done()
    }
  }

  func applicationDidResignActive(_ notification: Notification) { keep() }

  /// Closing the window leaves the number of requests in the Dock. Quitting ends everything.
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    var replied = false
    let end = {
      guard !replied else { return }
      replied = true
      sender.reply(toApplicationShouldTerminate: true)
    }
    keep(then: end)
    // A page that does not answer must not keep the application open.
    DispatchQueue.main.asyncAfter(deadline: .now() + 1, execute: end)
    return .terminateLater
  }

  func applicationWillTerminate(_ notification: Notification) {
    authentication?.invalidate()
    server?.stop()
  }

  @objc func reload(_ sender: Any?) { web.reload() }
}

extension App: WKNavigationDelegate {
  func ours(_ url: URL) -> Bool {
    url.scheme == origin?.scheme && url.host == origin?.host && url.port == origin?.port
  }

  /// Another site opens in the browser of the person, never in this window.
  private func outside(_ url: URL?) {
    if let url, ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) }
  }

  func webView(
    _ web: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    if action.shouldPerformDownload && url.scheme == "blob" { return decisionHandler(.download) }
    if ours(url) { return decisionHandler(.allow) }
    decisionHandler(.cancel)
    if action.navigationType == .linkActivated { outside(url) }
  }

  func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) {
    keep()
    #if SELFTEST
      selfTest()
    #endif
  }

  func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.reload() }

  func webView(
    _ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { download.delegate = self }
}

extension App: WKDownloadDelegate {
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = suggestedFilename
    panel.beginSheetModal(for: window) { answer in
      guard answer == .OK, let url = panel.url else { return completionHandler(nil) }
      // The panel already asked before replacing it, and a download refuses a file that exists.
      try? FileManager.default.removeItem(at: url)
      completionHandler(url)
    }
  }
}

extension App: WKUIDelegate {
  func webView(
    _ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    outside(action.request.url)
    return nil
  }

  func webView(
    _ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
}

/// Without this menu, Copy and Paste do nothing in the page.
func menu() -> NSMenu {
  let bar = NSMenu()
  func add(_ title: String, _ items: [NSMenuItem]) {
    let menu = NSMenu(title: title)
    items.forEach(menu.addItem)
    let holder = NSMenuItem()
    holder.submenu = menu
    bar.addItem(holder)
  }
  func item(_ title: String, _ action: Selector, _ key: String = "") -> NSMenuItem {
    NSMenuItem(title: title, action: action, keyEquivalent: key)
  }
  add(
    "Hawkeye",
    [
      item("About Hawkeye", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
      .separator(),
      item("Hide Hawkeye", #selector(NSApplication.hide(_:)), "h"),
      item("Quit Hawkeye", #selector(NSApplication.terminate(_:)), "q"),
    ])
  add(
    "Edit",
    [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "Z"),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
  add("View", [item("Reload", #selector(App.reload(_:)), "r")])
  add(
    "Window",
    [
      item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      item("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
  return bar
}

#if SELFTEST
  // Compiled only by the test: says what the window shows, takes a picture of it, then quits.
  extension App {
    func selfTest() {
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [self] in
        let script = """
          [location.pathname, document.title, document.cookie, document.documentElement.className,
            document.body.innerText]
          """
        web.evaluateJavaScript(script) { found, _ in
          let data = try! JSONSerialization.data(withJSONObject: found ?? [])
          print(String(decoding: data, as: UTF8.self))
          self.web.takeSnapshot(with: nil) { image, _ in
            if let file = ProcessInfo.processInfo.environment["SELFTEST_IMAGE"],
              let tiff = image?.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff)
            {
              try? bitmap.representation(using: .png, properties: [:])?
                .write(to: URL(fileURLWithPath: file))
            }
            NSApp.terminate(nil)
          }
        }
      }
    }
  }
#endif

if CommandLine.arguments.dropFirst().first == "--notify" { notify() }
let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.mainMenu = menu()
#if SELFTEST
  app.setActivationPolicy(.prohibited)
#else
  app.setActivationPolicy(.regular)
#endif
app.run()
