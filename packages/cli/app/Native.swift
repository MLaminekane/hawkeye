import AppKit
import CryptoKit
import LocalAuthentication
import WebKit

let dashboardURL = URL(string: "hawkeye://dashboard/")!

// The expected hashes are sealed by codesign when the person installs the application.
func verifiedRuntime(node: String, entry: String) -> Bool {
  guard let manifest = Bundle.main.url(forResource: "Integrity", withExtension: "json"),
    let data = try? Data(contentsOf: manifest),
    let files = try? JSONDecoder().decode([String: String].self, from: data),
    files[node] != nil, files[entry] != nil
  else { return false }
  let check = Process()
  check.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
  check.arguments = ["--verify", "--strict", Bundle.main.bundlePath]
  do { try check.run() } catch { return false }
  check.waitUntilExit()
  guard check.terminationStatus == 0 else { return false }
  for (path, expected) in files {
    guard let bytes = try? Data(contentsOf: URL(fileURLWithPath: path), options: .mappedIfSafe),
      SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == expected
    else { return false }
  }
  return true
}

typealias Frame = [String: Any]
typealias Reply = (Frame?) -> Void

// Static pages use a private scheme. API calls can only come from this window's main frame.
extension App: WKURLSchemeHandler, WKScriptMessageHandlerWithReply {
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, ours(url), !url.path.hasPrefix("/api/"),
      task.request.httpMethod == "GET", let server
    else {
      task.didFailWithError(URLError(.unsupportedURL))
      return
    }
    let key = ObjectIdentifier(task)
    tasks.insert(key)
    server.request(path: url.path.isEmpty ? "/" : url.path) { [weak self] frame in
      guard self?.tasks.remove(key) != nil else { return }
      guard let frame, let type = frame["type"] as? String,
        let base64 = frame["data"] as? String, let data = Data(base64Encoded: base64),
        let response = HTTPURLResponse(
          url: url, statusCode: 200, httpVersion: nil,
          headerFields: [
            "Content-Type": type, "Cache-Control": "no-store",
            "Content-Security-Policy":
              "default-src 'self'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
          ])
      else {
        task.didFailWithError(URLError(.badServerResponse))
        return
      }
      task.didReceive(response)
      task.didReceive(data)
      task.didFinish()
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    tasks.remove(ObjectIdentifier(task))
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler reply: @escaping (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame, let url = message.frameInfo.request.url, ours(url),
      message.webView === web, let server,
      let input = message.body as? Frame
    else { return reply(nil, "Invalid window") }
    if input["chooseFolder"] as? Bool == true {
      let panel = NSOpenPanel()
      panel.canChooseDirectories = true
      panel.canChooseFiles = false
      panel.allowsMultipleSelection = false
      panel.message = "Select a folder. Review the scope in Projects before saving."
      guard let window = web.window else { return reply(nil, "Window closed") }
      panel.beginSheetModal(for: window) { result in
        reply(result == .OK ? panel.url?.path : nil, nil)
      }
      return
    }
    guard let path = input["path"] as? String,
      path.hasPrefix("/api/"), !path.contains("\\"), !path.contains("\n"), !path.contains("\r"),
      let method = input["method"] as? String, ["GET", "POST"].contains(method),
      let body = input["body"] as? String, body.utf8.count <= 5_242_880,
      let project = input["project"] as? String
    else { return reply(nil, "Invalid request") }
    let send = { [weak self] in
      guard self?.server === server else { return reply(nil, "Session ended") }
      server.request(path: path, method: method, project: project, body: body) { frame in
        reply(frame, frame == nil ? "Hawkeye stopped" : nil)
      }
    }
    guard method == "POST" else { return send() }
    guard authentication == nil else { return reply(nil, "Finish the previous confirmation first") }
    let context = LAContext()
    authentication = context
    let action = String(path.dropFirst(5).prefix(100))
    context.evaluatePolicy(
      .deviceOwnerAuthentication,
      localizedReason: "Confirm Hawkeye action: " + action
    ) { [weak self] allowed, _ in
      DispatchQueue.main.async {
        guard let self, self.authentication === context else { return reply(nil, "Cancelled") }
        self.authentication = nil
        guard allowed else { return reply(nil, "Authentication cancelled. Nothing changed.") }
        send()
      }
    }
  }
}
