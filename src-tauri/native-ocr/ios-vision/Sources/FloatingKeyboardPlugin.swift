import Tauri
import UIKit
import WebKit

private final class FloatingKeyboardPlugin: Plugin {
    override func load(webview: WKWebView) {
        DispatchQueue.main.async { [weak webview] in
            guard let webview = webview, UIDevice.current.userInterfaceIdiom == .pad,
                  !webview.subviews.contains(where: { $0 is FloatingKeyboardProbe }) else { return }

            // Keep all keyboard constraints inside a noninteractive overlay. WKWebView
            // retains its own layout and continues to handle the docked keyboard.
            let probe = FloatingKeyboardProbe(frame: webview.bounds)
            probe.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            probe.isUserInteractionEnabled = false
            probe.accessibilityElementsHidden = true
            webview.addSubview(probe)

            let guide = probe.keyboardLayoutGuide
            guide.followsUndockedKeyboard = true
            let marker = UIView()
            marker.translatesAutoresizingMaskIntoConstraints = false
            probe.addSubview(marker)
            NSLayoutConstraint.activate([
                marker.leftAnchor.constraint(equalTo: guide.leftAnchor),
                marker.rightAnchor.constraint(equalTo: guide.rightAnchor),
                marker.topAnchor.constraint(equalTo: guide.topAnchor),
                marker.bottomAnchor.constraint(equalTo: guide.bottomAnchor),
            ])
        }
    }
}

private final class FloatingKeyboardProbe: UIView {
    private var lastFrame: CGRect?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            publish(nil)
        } else {
            setNeedsLayout()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard window != nil else { return }

        // UIKit clips the guide to the part of the keyboard in this app's window.
        // A hidden keyboard occupies just the bottom safe area.
        let frame = keyboardLayoutGuide.layoutFrame.intersection(bounds)
        let docked = frame.width >= bounds.width - 0.5 && frame.maxY >= bounds.maxY - 0.5
        let floating = !frame.isEmpty && !docked && frame.intersects(safeAreaLayoutGuide.layoutFrame)
        publish(floating ? frame : nil)
    }

    private func publish(_ nextFrame: CGRect?) {
        guard nextFrame != lastFrame, let webview = superview as? WKWebView else { return }
        lastFrame = nextFrame

        let detail: NSObject
        if let rect = nextFrame {
            detail = ["x": rect.minX, "y": rect.minY,
                      "width": rect.width, "height": rect.height] as NSDictionary
        } else {
            detail = NSNull()
        }
        webview.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('notegen:ios-floating-keyboard', { detail }))",
            arguments: ["detail": detail], in: nil, in: .page
        )
    }
}

@_cdecl("init_plugin_floating_keyboard")
func initFloatingKeyboardPlugin() -> Plugin {
    FloatingKeyboardPlugin()
}
