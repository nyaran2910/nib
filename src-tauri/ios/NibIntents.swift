// Nib's actions for Shortcuts, Siri and Spotlight. The notes are read and written by the Rust core
// (`src-tauri/src/core/intents.rs`) through `nib_intent`; actions that need the window queue a
// request there that the window takes once it is up.

import AppIntents
import Foundation

// MARK: - The Rust core

struct NibError: Error, CustomLocalizedStringResourceConvertible {
    /// "no_vault" | "not_found" | "bad_path" | "io" | "bad_request"
    let code: String
    let message: String

    static let failed = NibError(code: "io", message: "")

    var localizedStringResource: LocalizedStringResource {
        switch code {
        case "no_vault": return "Open Nib and set up a vault first."
        case "not_found": return "That note is no longer in the vault."
        case "bad_path": return "That place is not in the vault."
        default: return "Nib couldn’t do that. \(message)"
        }
    }
}

enum Nib {
    /// One request to the core and its reply; a reply with an error throws it.
    static func call(_ request: [String: Any]) throws -> [String: Any] {
        let data = try JSONSerialization.data(withJSONObject: request)
        let text = String(decoding: data, as: UTF8.self)
        guard let raw = text.withCString({ nib_intent($0) }) else { throw NibError.failed }
        defer { nib_intent_free(raw) }
        let parsed = try? JSONSerialization.jsonObject(with: Data(String(cString: raw).utf8))
        guard let reply = parsed as? [String: Any] else { throw NibError.failed }
        if let code = reply["code"] as? String {
            throw NibError(code: code, message: reply["error"] as? String ?? "")
        }
        return reply
    }
}

// MARK: - Notes and folders

struct NoteEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Note"
    static let defaultQuery = NoteQuery()

    /// Path inside the vault, e.g. "Folder/Note.md"
    let id: String
    @Property(title: "Name") var name: String
    @Property(title: "Folder") var folder: String

    init(id: String, name: String, folder: String) {
        self.id = id
        self.name = name
        self.folder = folder
    }

    init?(_ json: Any?) {
        guard let note = json as? [String: Any], let id = note["id"] as? String else { return nil }
        self.init(id: id, name: note["name"] as? String ?? id, folder: note["folder"] as? String ?? "")
    }

    static func list(_ reply: [String: Any]) -> [NoteEntity] {
        (reply["notes"] as? [Any] ?? []).compactMap { NoteEntity($0) }
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "\(name)",
            subtitle: folder.isEmpty ? nil : "\(folder)",
            image: DisplayRepresentation.Image(systemName: "doc.text")
        )
    }
}

struct NoteQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [NoteEntity] {
        NoteEntity.list(try Nib.call(["op": "notes", "ids": identifiers]))
    }

    func entities(matching string: String) async throws -> [NoteEntity] {
        NoteEntity.list(try Nib.call(["op": "notes", "query": string]))
    }

    /// The latest notes
    func suggestedEntities() async throws -> [NoteEntity] {
        NoteEntity.list(try Nib.call(["op": "notes"]))
    }
}

struct FolderEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Folder"
    static let defaultQuery = FolderQuery()

    /// Path inside the vault, e.g. "Work/Ideas"
    let id: String

    static func list(_ reply: [String: Any]) -> [FolderEntity] {
        (reply["folders"] as? [String] ?? []).map { FolderEntity(id: $0) }
    }

    var displayRepresentation: DisplayRepresentation {
        let parts = id.split(separator: "/")
        let parent = parts.dropLast().joined(separator: "/")
        return DisplayRepresentation(
            title: "\(String(parts.last ?? Substring(id)))",
            subtitle: parent.isEmpty ? nil : "\(parent)",
            image: DisplayRepresentation.Image(systemName: "folder")
        )
    }
}

struct FolderQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [FolderEntity] {
        FolderEntity.list(try Nib.call(["op": "folders", "ids": identifiers]))
    }

    func entities(matching string: String) async throws -> [FolderEntity] {
        FolderEntity.list(try Nib.call(["op": "folders", "query": string]))
    }

    func suggestedEntities() async throws -> [FolderEntity] {
        FolderEntity.list(try Nib.call(["op": "folders"]))
    }
}

enum NotePosition: String, AppEnum {
    case end
    case start

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Position"
    static let caseDisplayRepresentations: [NotePosition: DisplayRepresentation] = [
        .end: "At the End",
        .start: "At the Beginning",
    ]
}

// MARK: - Actions

struct NewNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "New Note"
    static let description = IntentDescription(
        "Creates a note in your vault. A note with the same name is never replaced; the new one gets a number."
    )

    /// Starts in the background, and comes forward to show the note when asked to
    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { [.background, .foreground(.dynamic)] }

    @Parameter(title: "Name")
    var name: String?

    @Parameter(title: "Content", inputOptions: String.IntentInputOptions(multiline: true))
    var content: String?

    @Parameter(title: "Folder")
    var folder: FolderEntity?

    @Parameter(title: "Open Note", default: true)
    var open: Bool

    static var parameterSummary: some ParameterSummary {
        Summary("Create \(\.$name) in \(\.$folder)") {
            \.$content
            \.$open
        }
    }

    func perform() async throws -> some IntentResult & ReturnsValue<NoteEntity> {
        var request: [String: Any] = [
            "op": "create",
            "untitled": String(localized: "Untitled"),
            "open": open,
        ]
        if let name { request["name"] = name }
        if let content { request["content"] = content }
        if let folder { request["folder"] = folder.id }
        guard let note = NoteEntity(try Nib.call(request)["note"]) else { throw NibError.failed }
        if open, #available(iOS 26.0, *) {
            try await continueInForeground(alwaysConfirm: false)
        }
        return .result(value: note)
    }
}

struct OpenNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Note"
    static let description = IntentDescription("Opens a note in Nib.")
    static let openAppWhenRun = true

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Note")
    var note: NoteEntity

    static var parameterSummary: some ParameterSummary {
        Summary("Open \(\.$note)")
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        _ = try Nib.call(["op": "open", "id": note.id])
        return .result()
    }
}

struct AddToNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "Add to Note"
    static let description = IntentDescription(
        "Adds text on lines of its own at the end of a note, or at its beginning after the properties, without opening Nib."
    )

    @Parameter(title: "Text", inputOptions: String.IntentInputOptions(multiline: true))
    var text: String

    @Parameter(title: "Note")
    var note: NoteEntity

    @Parameter(title: "Position", default: .end)
    var position: NotePosition

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$text) to \(\.$note)") {
            \.$position
        }
    }

    func perform() async throws -> some IntentResult & ReturnsValue<NoteEntity> {
        let reply = try Nib.call([
            "op": "add", "id": note.id, "text": text, "at_start": position == .start,
        ])
        return .result(value: NoteEntity(reply["note"]) ?? note)
    }
}

struct GetNoteTextIntent: AppIntent {
    static let title: LocalizedStringResource = "Get Note Text"
    static let description = IntentDescription("Gets the text of a note, properties included.")

    @Parameter(title: "Note")
    var note: NoteEntity

    static var parameterSummary: some ParameterSummary {
        Summary("Get the text of \(\.$note)")
    }

    func perform() async throws -> some IntentResult & ReturnsValue<String> {
        .result(value: try Nib.call(["op": "read", "id": note.id])["text"] as? String ?? "")
    }
}

struct FindNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Find Notes"
    static let description = IntentDescription(
        "Finds notes whose name or text contains the words, without opening Nib. Notes found by their name come first."
    )

    @Parameter(title: "Text")
    var query: String

    @Parameter(title: "Limit", default: 20, inclusiveRange: (1, 500))
    var limit: Int

    static var parameterSummary: some ParameterSummary {
        Summary("Find notes containing \(\.$query)") {
            \.$limit
        }
    }

    func perform() async throws -> some IntentResult & ReturnsValue<[NoteEntity]> {
        .result(value: NoteEntity.list(try Nib.call(["op": "find", "query": query, "limit": limit])))
    }
}

struct SearchNotesIntent: AppIntent {
    static let title: LocalizedStringResource = "Search Notes"
    static let description = IntentDescription("Opens search in Nib, with the words already in it.")
    static let openAppWhenRun = true

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }

    @Parameter(title: "Text")
    var query: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Search notes for \(\.$query)")
    }

    @MainActor
    func perform() async throws -> some IntentResult {
        _ = try Nib.call(["op": "search", "query": query ?? ""])
        return .result()
    }
}

struct QuickMemoIntent: AppIntent {
    static let title: LocalizedStringResource = "Quick Memo"
    static let description = IntentDescription("Opens a new tab in Nib, ready to write.")
    static let openAppWhenRun = true

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }

    @MainActor
    func perform() async throws -> some IntentResult {
        _ = try Nib.call(["op": "memo"])
        return .result()
    }
}

struct OpenNibIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Nib"
    static let description = IntentDescription("Opens Nib where you left it.")
    static let openAppWhenRun = true

    @available(iOS 26.0, *)
    static var supportedModes: IntentModes { .foreground }

    func perform() async throws -> some IntentResult {
        .result()
    }
}

// MARK: - Siri and Spotlight

struct NibShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: NewNoteIntent(),
            phrases: ["New note in \(.applicationName)", "Create a note in \(.applicationName)"],
            shortTitle: "New Note",
            systemImageName: "square.and.pencil"
        )
        AppShortcut(
            intent: QuickMemoIntent(),
            phrases: ["Quick memo in \(.applicationName)", "Write a memo in \(.applicationName)"],
            shortTitle: "Quick Memo",
            systemImageName: "note.text"
        )
        AppShortcut(
            intent: SearchNotesIntent(),
            phrases: ["Search \(.applicationName)", "Search notes in \(.applicationName)"],
            shortTitle: "Search Notes",
            systemImageName: "magnifyingglass"
        )
    }
}
