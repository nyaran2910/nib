import JavaScriptCore
import SwiftUI
import UIKit
import WebKit

// What the native side knows about the note in the web editor
@Observable final class Shell {
  var title = ""
  var tabs = 1
  var canGoBack = false
  var panel: UINode?
  var panelTitle = ""
  @ObservationIgnored weak var web: WKWebView?

  func run(_ js: String) { web?.evaluateJavaScript(js) }
  func command(_ id: String) { run("window.nib.api.commands.execute('\(id)')") }
}

// --- Extensions: JavaScript describes the panel, SwiftUI draws it
final class UINode: Identifiable {
  let id = UUID()
  let kind: String, text: String, icon: String?, indent: Int, children: [UINode], onTap: JSManagedValue?
  init?(_ v: JSValue?) {
    guard let v, v.isObject else { return nil }
    func str(_ k: String) -> String? { v.forProperty(k).flatMap { $0.isUndefined ? nil : $0.toString() } }
    kind = str("kind") ?? "text"; text = str("text") ?? ""; icon = str("icon")
    indent = Int(v.forProperty("indent")?.toInt32() ?? 0)
    let list = v.forProperty("children")
    let count = Int(list?.forProperty("length")?.toInt32() ?? 0)
    children = (0..<count).compactMap { UINode(list?.atIndex($0)) }
    if let f = v.forProperty("onTap"), f.isObject { onTap = JSManagedValue(value: f, andOwner: v.context.virtualMachine) } else { onTap = nil }
  }
}

struct NodeView: View {
  let node: UINode
  var body: some View {
    switch node.kind {
    case "list": List(node.children) { NodeView(node: $0) }
    case "row":
      Button { node.onTap?.value?.call(withArguments: []) } label: {
        Label(node.text, systemImage: node.icon ?? "circle").padding(.leading, CGFloat(node.indent) * 14)
      }.foregroundStyle(.primary)
    default: Text(node.text).foregroundStyle(.secondary)
    }
  }
}

@MainActor final class ExtensionHost {
  static let sample = """
  nib.register({
    title: "Outline",
    view(note) {
      const rows = note.split("\\n").flatMap((line, i) => {
        const m = /^(#{1,6}) (.+)/.exec(line);
        return m ? [ui.row(m[2], { icon: "number", indent: m[1].length - 1, onTap: () => nib.openLine(i + 1) })] : [];
      });
      return ui.list(rows.length ? rows : [ui.text("No headings")]);
    }
  });
  """
  let context = JSContext()!
  var registered: JSValue?
  init(shell: Shell) {
    context.exceptionHandler = { _, e in print("extension error:", e ?? "") }
    context.evaluateScript("""
      var ui = { list: (children) => ({ kind: "list", children }), row: (text, o = {}) => ({ kind: "row", text, ...o }), text: (text) => ({ kind: "text", text }) };
      var nib = {};
    """)
    let register: @convention(block) (JSValue) -> Void = { [weak self] in self?.registered = $0 }
    let openLine: @convention(block) (Int) -> Void = { line in
      shell.panel = nil
      shell.run("window.nib.api.workspace.openFile(window.nib.api.workspace.getActiveFilePath(), \(line))")
    }
    context.objectForKeyedSubscript("nib")?.setObject(register, forKeyedSubscript: "register" as NSString)
    context.objectForKeyedSubscript("nib")?.setObject(openLine, forKeyedSubscript: "openLine" as NSString)
    context.evaluateScript(Self.sample)
  }
  func open(in shell: Shell) {
    shell.web?.evaluateJavaScript("window.nib.api.editor.getContent()") { text, _ in
      let view = self.registered?.invokeMethod("view", withArguments: [text as? String ?? ""])
      shell.panelTitle = self.registered?.forProperty("title")?.toString() ?? ""
      shell.panel = UINode(view)
    }
  }
}

struct NativeBar: View {
  @Bindable var shell: Shell
  let extensions: ExtensionHost
  var body: some View {
    GlassEffectContainer(spacing: 8) {
      HStack(spacing: 8) {
        Button { shell.command("nib:go-back") } label: { Image(systemName: "chevron.left").frame(width: 48, height: 48) }
          .disabled(!shell.canGoBack).glassEffect(.regular.interactive(), in: .circle)
        HStack(spacing: 0) {
          Menu {
            Button("Outline (extension)", systemImage: "puzzlepiece.extension") { extensions.open(in: shell) }
            Button("Commands…", systemImage: "command") { shell.command("nib:command-palette") }
            Divider()
            Button("Archive", systemImage: "archivebox") { shell.command("nib:archive-note") }
            Button("Delete", systemImage: "trash", role: .destructive) { shell.command("nib:delete-note") }
          } label: { Image(systemName: "text.alignleft").frame(width: 46, height: 48) }
          Button { shell.command("nib:search-omni") } label: { Text(shell.title).lineLimit(1).frame(maxWidth: .infinity) }
          Button { shell.command("nib:new-note") } label: { Image(systemName: "square.and.pencil").frame(width: 46, height: 48) }
        }.glassEffect(.regular.interactive(), in: .capsule)
        Button { shell.command("nib:next-tab") } label: { Image(systemName: "square.on.square").frame(width: 48, height: 48) }
          .glassEffect(.regular.interactive(), in: .circle)
      }
    }
    .font(.system(size: 18)).foregroundStyle(.primary).padding(.horizontal, 28)
    .sheet(item: $shell.panel) { node in
      NavigationStack { NodeView(node: node).navigationTitle(shell.panelTitle).navigationBarTitleDisplayMode(.inline) }
        .presentationDetents([.medium, .large])
    }
  }
}

final class Messages: NSObject, WKScriptMessageHandler {
  let shell: Shell
  init(_ shell: Shell) { self.shell = shell }
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    guard let d = m.body as? [String: Any] else { return }
    shell.title = d["title"] as? String ?? ""
    shell.tabs = d["tabs"] as? Int ?? 1
    shell.canGoBack = d["back"] as? Bool ?? false
  }
}

@objc(NativeShell) @MainActor final class NativeShell: NSObject {
  static let shell = Shell()
  static var extensions: ExtensionHost?
  static var attached = false
  @objc static func start() {
    NotificationCenter.default.addObserver(forName: UIWindow.didBecomeKeyNotification, object: nil, queue: .main) { n in
      let window = n.object as? UIWindow
      MainActor.assumeIsolated { waitForWeb(in: window) }
    }
  }
  static func find(_ v: UIView) -> WKWebView? { (v as? WKWebView) ?? v.subviews.lazy.compactMap(find).first }
  static func waitForWeb(in window: UIWindow?) {
    guard !attached, let window, let root = window.rootViewController else { return }
    guard let web = find(window) else { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { waitForWeb(in: window) }; return }
    attached = true
    shell.web = web
    extensions = ExtensionHost(shell: shell)
    web.configuration.userContentController.add(Messages(shell), name: "shell")
    let host = UIHostingController(rootView: NativeBar(shell: shell, extensions: extensions!))
    host.view.backgroundColor = .clear
    host.view.translatesAutoresizingMaskIntoConstraints = false
    root.addChild(host); root.view.addSubview(host.view); host.didMove(toParent: root)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: root.view.leadingAnchor), host.view.trailingAnchor.constraint(equalTo: root.view.trailingAnchor),
      host.view.bottomAnchor.constraint(equalTo: root.view.safeAreaLayoutGuide.bottomAnchor), host.view.heightAnchor.constraint(equalToConstant: 48),
    ])
    host.safeAreaRegions = []
    // Hide the web bar and report what it shows
    Timer.scheduledTimer(withTimeInterval: 0.4, repeats: true) { _ in
      MainActor.assumeIsolated { web.evaluateJavaScript("""
        (() => { const bar = document.querySelector('.nib-bar'); if (!bar) return; bar.style.display = 'none';
          webkit.messageHandlers.shell.postMessage({ title: document.querySelector('.nib-bar-title')?.textContent ?? '', tabs: 1, back: !document.querySelector('.nib-bar-back button')?.disabled }); })()
      """) }
    }
  }
}

@_cdecl("nib_native_start") public func nibNativeStart() { MainActor.assumeIsolated { NativeShell.start() } }
