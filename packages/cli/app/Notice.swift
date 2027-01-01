import AppKit
import UserNotifications

private func end(_ problem: String?) -> Never {
  if let problem { FileHandle.standardError.write(Data((problem + "\n").utf8)) }
  exit(problem == nil ? 0 : 1)
}

/// `Hawkeye --notify`: shows one notification without a window, then ends. The monitor calls it, with
/// the text on the standard input. It never asks for the permission: the application does, when a person opens it.
func notify() -> Never {
  guard let data = try? FileHandle.standardInput.readToEnd(),
    let input = try? JSONSerialization.jsonObject(with: data) as? [String: String],
    let id = input["id"], let title = input["title"], let body = input["body"],
    let page = input["page"]
  else { end("Nothing to show") }
  let center = UNUserNotificationCenter.current()
  center.getNotificationSettings { settings in
    switch settings.authorizationStatus {
    case .notDetermined: end("Open the Hawkeye application once, and accept its notifications")
    case .denied: end("Refused in System Settings, Notifications, Hawkeye")
    default: break
    }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    content.userInfo = ["page": page]
    center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in
      end(error?.localizedDescription)
    }
  }
  dispatchMain()
}

extension App: UNUserNotificationCenterDelegate {
  /// Before the end of the launch: a click on a notification can be what opened the application.
  func allowNotices() {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler show: @escaping (UNNotificationPresentationOptions) -> Void
  ) { show([.banner, .list, .sound]) }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let page = response.notification.request.content.userInfo["page"] as? String
    DispatchQueue.main.async {
      self.go(to: page ?? "/")
      done()
    }
  }
}
