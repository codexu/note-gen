import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
    private let label = UILabel()
    private let send = UIButton(type: .system)
    private let cancel = UIButton(type: .system)
    private let progress = UIProgressView(progressViewStyle: .default)
    private var providers: [NSItemProvider] = []
    private var staging: URL?
    private let files = FileManager.default

    override func viewDidLoad() {
        super.viewDidLoad()
        providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        view.backgroundColor = .systemGroupedBackground
        preferredContentSize = CGSize(width: 400, height: 256)
        let title = UILabel()
        title.text = "NoteGen"
        title.font = .preferredFont(forTextStyle: .headline)
        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .body)
        label.text = chinese ? "发送后，打开 NoteGen 确认导入。" : "Open NoteGen after sending to review the import."
        send.configuration = .filled()
        send.setTitle(chinese ? "发送 (\(providers.count))" : "Send (\(providers.count))", for: .normal)
        send.addTarget(self, action: #selector(start), for: .touchUpInside)
        cancel.setTitle(chinese ? "取消" : "Cancel", for: .normal)
        cancel.addTarget(self, action: #selector(close), for: .touchUpInside)
        progress.isHidden = true
        let buttons = UIStackView(arrangedSubviews: [cancel, send])
        buttons.spacing = 24
        buttons.distribution = .fillEqually
        let stack = UIStackView(arrangedSubviews: [title, label, progress, buttons])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 18
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
            progress.widthAnchor.constraint(equalTo: stack.widthAnchor),
            buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
    }

    @objc private func close() {
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    @objc private func start() {
        guard (1...16).contains(providers.count),
              let group = files.containerURL(forSecurityApplicationGroupIdentifier: "group.com.codexu.NoteGen.share") else {
            failed()
            return
        }
        let root = group.appendingPathComponent("Inbox")
        let folder = root.appendingPathComponent("." + UUID().uuidString)
        staging = folder
        send.isEnabled = false
        cancel.isEnabled = false
        isModalInPresentation = true
        progress.isHidden = false
        label.text = chinese ? "正在发送…" : "Sending…"
        receive(0, folder: folder)
    }

    private func failed() {
        if let staging = staging { try? files.removeItem(at: staging) }
        isModalInPresentation = false
        label.text = chinese ? "发送失败。请检查文件权限，最多 16 项，每个文件不超过 64 MB。" :
            "Check file access and try again. Limit 16 items, 64 MB per file."
        progress.isHidden = true
        cancel.isEnabled = true
        send.isEnabled = true
        send.setTitle(chinese ? "重试" : "Retry", for: .normal)
    }

    // Publish only complete batches. Provider URLs expire when their callback returns.
    private func receive(_ index: Int, folder: URL) {
        progress.progress = Float(index) / Float(providers.count)
        if index == providers.count {
            do {
                let destination = folder.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
                try files.moveItem(at: folder, to: destination)
                extensionContext?.completeRequest(returningItems: nil)
            } catch { failed() }
            return
        }
        let provider = providers[index]
        let item = folder.appendingPathComponent(UUID().uuidString)
        do { try files.createDirectory(at: item, withIntermediateDirectories: true) }
        catch { failed(); return }

        func finish(_ write: () throws -> Void) {
            do {
                try write()
                DispatchQueue.main.async { self.receive(index + 1, folder: folder) }
            } catch { DispatchQueue.main.async { self.failed() } }
        }

        let fileURL = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        let webURL = provider.hasItemConformingToTypeIdentifier(UTType.url.identifier)
        let text = provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)
        if !fileURL && (webURL || (text && provider.suggestedName?.contains(".") != true)) {
            provider.loadItem(forTypeIdentifier: (webURL ? UTType.url : UTType.plainText).identifier, options: nil) { value, _ in
                finish {
                    let string = (value as? URL)?.absoluteString ?? (value as? String)
                        ?? (value as? Data).flatMap { String(data: $0, encoding: .utf8) }
                    guard let string = string, !string.isEmpty, string.utf8.count <= 1048576,
                          !webURL || ["http", "https"].contains(URL(string: string)?.scheme?.lowercased() ?? "") else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    try string.write(to: item.appendingPathComponent("text"), atomically: true, encoding: .utf8)
                }
            }
            return
        }
        func store(_ url: URL?) throws {
            guard let url = url, url.isFileURL else { throw CocoaError(.fileReadUnknown) }
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let properties = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
            guard properties.isRegularFile == true, properties.isSymbolicLink != true,
                  let size = properties.fileSize, size <= 64 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
            let dir = item.appendingPathComponent("file")
            try self.files.createDirectory(at: dir, withIntermediateDirectories: true)
            try self.files.copyItem(at: url, to: dir.appendingPathComponent(url.lastPathComponent))
        }
        if fileURL {
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { value, _ in
                finish { try store(value as? URL) }
            }
        } else if let type = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .data) == true }) {
            provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in finish { try store(url) } }
        } else { failed() }
    }
}
