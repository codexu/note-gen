import QuartzCore
import Tauri
import UIKit
import WebKit

private struct HapticArgs: Decodable {
    let kind: String
}

private struct AppearanceArgs: Decodable {
    let darkIcons: Bool
}

private final class FloatingKeyboardPlugin: Plugin {
    @objc func syncAppearance(_ invoke: Invoke) throws {
        let darkIcons = try invoke.parseArgs(AppearanceArgs.self).darkIcons
        DispatchQueue.main.async {
            // The Tauri host opts out of controller-based status bar appearance in Info.plist.
            if Bundle.main.object(forInfoDictionaryKey: "UIViewControllerBasedStatusBarAppearance") as? Bool == false {
                UIApplication.shared.statusBarStyle = darkIcons ? .darkContent : .lightContent
            }
            let scale = UIFont.preferredFont(forTextStyle: .body).pointSize / 17
            invoke.resolve([
                "fontScale": Double(scale),
                "reduceTransparency": UIAccessibility.isReduceTransparencyEnabled,
                "increaseContrast": UIAccessibility.isDarkerSystemColorsEnabled
            ])
        }
    }

    @objc func performHaptic(_ invoke: Invoke) throws {
        let kind = try invoke.parseArgs(HapticArgs.self).kind
        DispatchQueue.main.async {
            switch kind {
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "pickup": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            case "error": UINotificationFeedbackGenerator().notificationOccurred(.error)
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            default: break
            }
            invoke.resolve()
        }
    }

    override func load(webview: WKWebView) {
        DispatchQueue.main.async { [weak webview] in
            guard let webview = webview,
                  !webview.subviews.contains(where: { $0 is KeyboardFrameProbe }) else { return }

            // Keep all keyboard constraints inside a noninteractive overlay. WKWebView
            // retains its own layout and continues to handle the docked keyboard.
            let probe = KeyboardFrameProbe(frame: webview.bounds)
            probe.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            probe.isUserInteractionEnabled = false
            probe.accessibilityElementsHidden = true
            webview.addSubview(probe)
            for name in [UIContentSizeCategory.didChangeNotification,
                         UIAccessibility.reduceTransparencyStatusDidChangeNotification,
                         UIAccessibility.darkerSystemColorsStatusDidChangeNotification] {
                NotificationCenter.default.addObserver(probe, selector: #selector(KeyboardFrameProbe.appearanceChanged),
                                                       name: name, object: nil)
            }

            let guide = probe.keyboardLayoutGuide
            guide.followsUndockedKeyboard = true
            let marker = probe.marker
            if UIDevice.current.userInterfaceIdiom == .phone {
                NotificationCenter.default.addObserver(
                    probe, selector: #selector(KeyboardFrameProbe.keyboardWillChange(_:)),
                    name: UIResponder.keyboardWillChangeFrameNotification, object: nil
                )
            }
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

private final class KeyboardFrameProbe: UIView {
    let marker = UIView()
    private var lastFrame: CGRect?
    private var lastDockedFrame: CGRect?
    private var lastPresentedTop: CGFloat?
    private var displayLink: CADisplayLink?
    private var animationEnd: CFTimeInterval = 0

    // Auto Layout can report the destination immediately. Sample the layer
    // constrained to the keyboard guide only while UIKit animates the change.
    @objc func keyboardWillChange(_ notification: Notification) {
        guard let window = window,
              let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber
        else { return }
        animationEnd = CACurrentMediaTime() + duration.doubleValue
        guard duration.doubleValue > 0, displayLink == nil else { return }
        let link = CADisplayLink(target: self, selector: #selector(sampleKeyboard(_:)))
        let maximum = Float(window.screen.maximumFramesPerSecond)
        if maximum > 60 {
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: maximum, preferred: maximum)
        }
        displayLink = link
        link.add(to: .main, forMode: .common)
        reportKeyboard()
    }

    @objc private func sampleKeyboard(_ link: CADisplayLink) {
        if link.timestamp >= animationEnd {
            link.invalidate()
            displayLink = nil
        }
        reportKeyboard()
    }

    private var presentedTop: CGFloat? {
        guard displayLink != nil, let rect = marker.layer.presentation()?.frame,
              abs(rect.width - bounds.width) < 1 else { return nil }
        // A resting guide includes the home indicator, already reserved by the tab bar.
        return rect.minY >= safeAreaLayoutGuide.layoutFrame.maxY ? bounds.height : max(0, rect.minY)
    }

    @objc func appearanceChanged() {
        (superview as? WKWebView)?.evaluateJavaScript(
            "window.dispatchEvent(new Event('notegen:appearance'))", completionHandler: nil
        )
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            displayLink?.invalidate()
            displayLink = nil
            publish(nil)
            publishDocked(nil)
        } else {
            setNeedsLayout()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        reportKeyboard()
    }

    private func reportKeyboard() {
        guard window != nil else { return }

        // UIKit clips the guide to the part of the keyboard in this app's window.
        // A hidden keyboard occupies just the bottom safe area.
        let frame = keyboardLayoutGuide.layoutFrame.intersection(bounds)
        let docked = frame.width >= bounds.width - 0.5 && frame.maxY >= bounds.maxY - 0.5
        let visible = !frame.isEmpty && frame.intersects(safeAreaLayoutGuide.layoutFrame)
        publishDocked(visible && docked ? frame : nil, presented: presentedTop)
        publish(visible && !docked ? frame : nil)
    }

    // Report the unobstructed height in WebView coordinates, not a second
    // inset to subtract from an already resized visual viewport.
    private func publishDocked(_ frame: CGRect?, presented: CGFloat? = nil) {
        guard frame != lastDockedFrame || presented != lastPresentedTop,
              let webview = superview as? WKWebView else { return }
        lastDockedFrame = frame
        lastPresentedTop = presented
        let detail: NSObject
        if frame != nil || presented != nil {
            var geometry = ["top": frame?.minY ?? bounds.height, "width": bounds.width, "height": bounds.height]
            if let top = presented { geometry["presentedTop"] = top }
            detail = geometry as NSDictionary
        } else {
            detail = NSNull()
        }
        webview.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('notegen:ios-docked-keyboard', { detail }))",
            arguments: ["detail": detail], in: nil, in: .page
        )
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
