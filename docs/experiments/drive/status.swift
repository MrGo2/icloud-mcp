// Metadata only. Keep filenames off the command line and out of the output.
import Foundation

let paths = try JSONDecoder().decode([String].self, from: FileHandle.standardInput.readDataToEndOfFile())
let states = paths.map { path -> String in
    let url = URL(fileURLWithPath: path)
    do {
        let values = try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey, .isRegularFileKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink == false else { return "excluded" }
        switch values.ubiquitousItemDownloadingStatus {
        case .current: return "current"
        case .downloaded: return "stale"
        case .notDownloaded: return "remote"
        default: return "unknown"
        }
    } catch { return "error" }
}
FileHandle.standardOutput.write(try JSONEncoder().encode(states))
