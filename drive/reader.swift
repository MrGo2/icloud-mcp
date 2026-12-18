// Invoked with a JSON request on stdin. Never print diagnostics or file paths.
import Darwin
import Foundation

struct Request: Decodable {
    let root: String
    let path: String
    let dev: String
    let ino: String
    let maxBytes: Int
}

let limit = 256 * 1024
let policy = IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES
let disabled = IOPOL_MATERIALIZE_DATALESS_FILES_OFF

func sameFile(_ a: stat, _ b: stat) -> Bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
    a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
    a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec &&
    b.st_nlink == 1 && b.st_flags & UInt32(SF_DATALESS | UF_HIDDEN) == 0
}

func disableDownloads() {
    guard setiopolicy_np(policy, IOPOL_SCOPE_PROCESS, disabled) == 0,
          getiopolicy_np(policy, IOPOL_SCOPE_PROCESS) == disabled else { exit(10) }
}

func visibleDirectory(_ fd: Int32) -> stat {
    var info = stat()
    guard fd >= 0, fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFDIR,
          info.st_flags & UInt32(UF_HIDDEN) == 0 else { exit(10) }
    return info
}

func checkGrantParents(_ root: String) {
    let base = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Mobile Documents/com~apple~CloudDocs").path
    guard root.hasPrefix(base + "/") else { exit(10) }
    var parent = (root as NSString).deletingLastPathComponent
    while parent != base {
        guard parent.hasPrefix(base + "/") else { exit(10) }
        let fd = open(parent, O_NOFOLLOW_ANY | O_DIRECTORY | O_RDONLY)
        _ = visibleDirectory(fd)
        close(fd)
        parent = (parent as NSString).deletingLastPathComponent
    }
}

func readLocal(_ request: Request) -> Data {
    let path = request.path
    guard (1...limit).contains(request.maxBytes), path.utf8.count <= 4096,
          path.rangeOfCharacter(from: .controlCharacters) == nil,
          path.split(separator: "/", omittingEmptySubsequences: false)
            .allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") }) else { exit(10) }
    guard ["txt", "md", "csv"].contains((path as NSString).pathExtension.lowercased()) else { exit(11) }

    checkGrantParents(request.root)
    let root = open(request.root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY)
    guard root >= 0 else { exit(10) }
    defer { close(root) }
    let folder = visibleDirectory(root)
    guard String(folder.st_dev) == request.dev,
          String(folder.st_ino) == request.ino else { exit(10) }

    let flags = O_NONBLOCK | O_NOFOLLOW_ANY
    let parts = path.split(separator: "/").map(String.init)
    guard let leaf = parts.last, parts.count <= 64 else { exit(10) }
    var parent = root
    var parents: [(Int32, String, Int32, stat)] = []
    defer { for (_, _, fd, _) in parents { close(fd) } }
    for part in parts.dropLast() {
        let next = openat(parent, part, flags | O_DIRECTORY | O_RDONLY)
        parents.append((parent, part, next, visibleDirectory(next)))
        parent = next
    }
    let metadata = openat(parent, leaf, flags | O_EVTONLY)
    guard metadata >= 0 else { exit(10) }
    defer { close(metadata) }
    var initial = stat()
    guard fstat(metadata, &initial) == 0, initial.st_mode & S_IFMT == S_IFREG,
          initial.st_nlink == 1, initial.st_flags & UInt32(UF_HIDDEN) == 0 else { exit(10) }
    guard initial.st_flags & UInt32(SF_DATALESS) == 0 else { exit(12) }
    guard initial.st_size >= 0, initial.st_size <= request.maxBytes else { exit(13) }
    let url = URL(fileURLWithPath: "/.vol/\(initial.st_dev)/\(initial.st_ino)", isDirectory: false)
    let values = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
    switch values?.ubiquitousItemDownloadingStatus {
    case .current: break
    case .notDownloaded: exit(12)
    case .downloaded: exit(14)
    default: exit(15)
    }

    let fd = openat(parent, leaf, flags | O_RDONLY)
    guard fd >= 0 else { exit(10) }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    defer { close(fd) }
    var checked = stat()
    guard fstat(fd, &checked) == 0, sameFile(initial, checked) else { exit(10) }
    let data: Data
    do { data = try handle.read(upToCount: request.maxBytes) ?? Data() }
    catch { exit(10) }
    guard data.count == initial.st_size, fstat(fd, &checked) == 0,
          sameFile(initial, checked) else { exit(10) }
    for (dir, part, _, original) in parents {
        let again = openat(dir, part, flags | O_DIRECTORY | O_RDONLY)
        defer { close(again) }
        let current = visibleDirectory(again)
        guard current.st_dev == original.st_dev, current.st_ino == original.st_ino else { exit(10) }
    }
    let final = openat(parent, leaf, flags | O_EVTONLY)
    guard final >= 0 else { exit(10) }
    defer { close(final) }
    guard fstat(final, &checked) == 0, sameFile(initial, checked) else { exit(10) }
    checkGrantParents(request.root)
    _ = visibleDirectory(root)
    guard !data.contains(0), String(data: data, encoding: .utf8) != nil else { exit(11) }
    return data
}

disableDownloads()
if CommandLine.arguments.dropFirst().first == "--check" {
    print("drive-reader-ready")
    exit(0)
}
guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
else { exit(10) }
FileHandle.standardOutput.write(readLocal(request))
