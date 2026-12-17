// Read a bounded, already-current PDF from an explicitly scoped Drive folder.
// Input is JSON on stdin. In survey mode only state labels leave this process.
import Darwin
import Foundation

struct Request: Decodable {
    let folder: String
    let files: [String]
    let read: Bool
}

func require(_ condition: Bool) {
    if !condition { exit(2) }
}

func safe(_ path: String) -> Bool {
    !path.utf8.contains(0) && path.split(separator: "/", omittingEmptySubsequences: false)
        .allSatisfy { !$0.isEmpty && !$0.hasPrefix(".") }
}

let policy = IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES
require(setiopolicy_np(policy, IOPOL_SCOPE_PROCESS, IOPOL_MATERIALIZE_DATALESS_FILES_OFF) == 0)
guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
else { exit(2) }
let root = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs", isDirectory: true)
require(request.folder.isEmpty || safe(request.folder))
let base = request.folder.isEmpty ? root : root.appendingPathComponent(request.folder, isDirectory: true)
let folder = open(base.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY)
require(folder >= 0)
defer { close(folder) }
require(!request.read || request.files.count == 1)

func inspect(_ name: String) -> String {
    guard safe(name), name.lowercased().hasSuffix(".pdf") else { return "denied" }
    let flags = O_NOFOLLOW_ANY | O_NONBLOCK
    let fd = openat(folder, name, flags | O_EVTONLY)
    guard fd >= 0 else { return "unavailable" }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG else { return "excluded" }
    let url = base.appendingPathComponent(name, isDirectory: false)
    let state = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
    let absent = info.st_flags & UInt32(SF_DATALESS) != 0
    switch state?.ubiquitousItemDownloadingStatus {
    case .notDownloaded: return absent ? "remote" : "disagree"
    case .downloaded: return "stale"
    case .current: if absent { return "disagree" }
    default: return "unknown"
    }
    let limit = 8 * 1024 * 1024
    guard info.st_size > 0, info.st_size <= limit else { return "size" }
    if !request.read { return "current" }
    let input = openat(folder, name, flags | O_RDONLY)
    guard input >= 0 else { return "unavailable" }
    let handle = FileHandle(fileDescriptor: input, closeOnDealloc: true)
    var checked = stat()
    guard fstat(input, &checked) == 0, checked.st_dev == info.st_dev,
          checked.st_ino == info.st_ino, checked.st_flags & UInt32(SF_DATALESS) == 0,
          let data = try? handle.read(upToCount: limit + 1), data.count == info.st_size
    else { return "changed" }
    guard data.starts(with: "%PDF-".utf8) else { return "invalidHeader" }
    FileHandle.standardOutput.write(data)
    return "sent"
}

let results = request.files.map(inspect)
if request.read {
    if results == ["invalidHeader"] { exit(3) }
    if results == ["changed"] { exit(4) }
    require(results == ["sent"])
} else {
    FileHandle.standardOutput.write(try JSONEncoder().encode(results))
}
