import Foundation
import Tauri

private struct InboxArgs: Decodable {
    let directory: String
    let id: String?
    let keep: Bool?
}

private struct InboxItem: Encodable {
    let id: String
    let name: String?
    let text: String?
}

private struct InboxResult: Encodable {
    let files: [InboxItem]
    let skipped: Int
    var unreadableBatch = false
}

private let inboxQueue = DispatchQueue(label: "com.codexu.NoteGen.inbox")

enum MobileInbox {
    private static func inboxRoot() -> URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.codexu.NoteGen.share")?
            .appendingPathComponent("Inbox")
    }

    static func read(_ invoke: Invoke) {
        inboxQueue.async {
            let fm = FileManager.default
            guard let root = inboxRoot(), fm.fileExists(atPath: root.path) else {
                invoke.resolve(InboxResult(files: [], skipped: 0))
                return
            }
            do {
                var items: [InboxItem] = []
                var skipped = 0
                func folders(_ url: URL) throws -> [URL] {
                    try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])
                        .filter { UUID(uuidString: $0.lastPathComponent) != nil }
                }
                // Only published UUID folders indicate an incoming share.
                // A failed check of the root alone does not imply a failed import.
                var unreadableBatch = false
                for batch in try folders(root) {
                    let children: [URL]
                    do {
                        children = try folders(batch)
                    } catch {
                        if fm.fileExists(atPath: batch.path) { unreadableBatch = true }
                        continue
                    }
                    for item in children {
                        let id = batch.lastPathComponent + "/" + item.lastPathComponent
                        do {
                            let text = item.appendingPathComponent("text")
                            if fm.fileExists(atPath: text.path) {
                                let value = try String(contentsOf: text, encoding: .utf8)
                                items.append(InboxItem(id: id, name: nil, text: value))
                                continue
                            }
                            let dir = item.appendingPathComponent("file")
                            guard let file = try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).first else {
                                throw CocoaError(.fileReadNoSuchFile)
                            }
                            items.append(InboxItem(id: id, name: file.lastPathComponent, text: nil))
                        } catch { skipped += 1 }
                    }
                }
                invoke.resolve(InboxResult(files: items, skipped: skipped, unreadableBatch: unreadableBatch))
            } catch { invoke.reject(error.localizedDescription) }
        }
    }

    static func process(_ invoke: Invoke, prepare: Bool) {
        inboxQueue.async {
            do {
                let args = try invoke.parseArgs(InboxArgs.self)
                guard let root = inboxRoot(), let id = args.id,
                      id.components(separatedBy: "/").count == 2,
                      id.components(separatedBy: "/").allSatisfy({ UUID(uuidString: $0) != nil }) else {
                    throw CocoaError(.fileReadInvalidFileName)
                }
                let fm = FileManager.default
                let item = root.appendingPathComponent(id)
                let folder = URL(fileURLWithPath: args.directory).appendingPathComponent(id)
                if prepare {
                    // Only confirmed files need a copy accessible to the host's file scope.
                    let dir = item.appendingPathComponent("file")
                    guard let file = try fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).first else {
                        throw CocoaError(.fileReadNoSuchFile)
                    }
                    try fm.createDirectory(at: folder, withIntermediateDirectories: true)
                    let copy = folder.appendingPathComponent(file.lastPathComponent)
                    if !fm.fileExists(atPath: copy.path) {
                        let temporary = folder.appendingPathComponent(UUID().uuidString)
                        defer { try? fm.removeItem(at: temporary) }
                        try fm.copyItem(at: file, to: temporary)
                        try fm.moveItem(at: temporary, to: copy)
                    }
                    invoke.resolve(["path": copy.path])
                    return
                }
                func remove(_ item: URL) throws {
                    if fm.fileExists(atPath: item.path) { try fm.removeItem(at: item) }
                    let parent = item.deletingLastPathComponent()
                    if (try? fm.contentsOfDirectory(atPath: parent.path).isEmpty) == true {
                        try? fm.removeItem(at: parent)
                    }
                }
                if args.keep != true {
                    try remove(folder)
                }
                try remove(item)
                invoke.resolve(["status": "done"])
            } catch { invoke.reject(error.localizedDescription) }
        }
    }
}
