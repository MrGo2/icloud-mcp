// Invoked with a JSON request on stdin. Never print diagnostics or file paths.
import Darwin
import Foundation

struct Request: Decodable {
    let root: String
    let path: String
    let dev: String
    let ino: String
}

let limit = 256 * 1024
let policy = IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES
let disabled = IOPOL_MATERIALIZE_DATALESS_FILES_OFF

func sameFile(_ a: stat, _ b: stat) -> Bool {
    a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
    a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
    a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec &&
    b.st_nlink == 1 && b.st_flags & UInt32(SF_DATALESS) == 0
}

func readLocal(_ request: Request) -> Data {
    guard setiopolicy_np(policy, IOPOL_SCOPE_PROCESS, disabled) == 0,
          getiopolicy_np(policy, IOPOL_SCOPE_PROCESS) == disabled else { exit(10) }
    let path = request.path
    guard path.utf8.count <= 4096,
          path.rangeOfCharacter(from: .controlCharacters) == nil,
          path.split(separator: "/", omittingEmptySubsequences: false)
            .allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") }) else { exit(10) }
    guard ["txt", "md", "csv"].contains((path as NSString).pathExtension.lowercased()) else { exit(11) }

    let root = open(request.root, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY)
    guard root >= 0 else { exit(10) }
    defer { close(root) }
    var folder = stat()
    guard fstat(root, &folder) == 0, String(folder.st_dev) == request.dev,
          String(folder.st_ino) == request.ino else { exit(10) }

    let flags = O_NONBLOCK | O_NOFOLLOW_ANY
    let metadata = openat(root, path, flags | O_EVTONLY)
    guard metadata >= 0 else { exit(10) }
    defer { close(metadata) }
    var initial = stat()
    guard fstat(metadata, &initial) == 0, initial.st_mode & S_IFMT == S_IFREG,
          initial.st_nlink == 1 else { exit(10) }
    guard initial.st_flags & UInt32(SF_DATALESS) == 0 else { exit(12) }
    guard initial.st_size >= 0, initial.st_size <= limit else { exit(13) }
    let url = URL(fileURLWithPath: request.root, isDirectory: true)
        .appendingPathComponent(path, isDirectory: false)
    let values = try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
    guard values?.ubiquitousItemDownloadingStatus == .current else { exit(12) }

    let fd = openat(root, path, flags | O_RDONLY)
    guard fd >= 0 else { exit(10) }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: false)
    defer { close(fd) }
    var checked = stat()
    guard fstat(fd, &checked) == 0, sameFile(initial, checked) else { exit(10) }
    let data: Data
    do { data = try handle.read(upToCount: limit + 1) ?? Data() }
    catch { exit(10) }
    guard data.count == initial.st_size, fstat(fd, &checked) == 0,
          sameFile(initial, checked) else { exit(10) }
    let final = openat(root, path, flags | O_EVTONLY)
    guard final >= 0 else { exit(10) }
    defer { close(final) }
    guard fstat(final, &checked) == 0, sameFile(initial, checked) else { exit(10) }
    guard !data.contains(0), String(data: data, encoding: .utf8) != nil else { exit(11) }
    return data
}

guard let request = try? JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
else { exit(10) }
FileHandle.standardOutput.write(readLocal(request))
