// SPDX-License-Identifier: AGPL-3.0-only
import ExpoModulesCore
import Foundation

/// What react-native-cloud-storage doesn't expose (issue #35):
/// - whether a backup file in the app's iCloud container has reached iCloud,
///   and why not. Writing only puts the file in the local container; iOS
///   uploads it later, and a full iCloud is reported only on the file.
/// - excluding the database from the phone's own iCloud/Finder backup while
///   Pernce's encrypted backups are on.
public class PernceICloudModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PernceICloud")

    // { state: "uploaded" | "uploading" | "waiting" | "missing" | "unavailable",
    //   error: "quota" | "unavailable" | "other" | nil, message }
    AsyncFunction("uploadState") { (name: String) -> [String: Any?] in
      let fm = FileManager.default
      guard fm.ubiquityIdentityToken != nil, let container = fm.url(forUbiquityContainerIdentifier: nil) else {
        return ["state": "unavailable", "error": nil, "message": nil]
      }
      var url = container.appendingPathComponent(name)
      guard fm.fileExists(atPath: url.path) else {
        return ["state": "missing", "error": nil, "message": nil]
      }
      url.removeAllCachedResourceValues()
      let values = try url.resourceValues(forKeys: [
        .ubiquitousItemIsUploadedKey,
        .ubiquitousItemIsUploadingKey,
        .ubiquitousItemUploadingErrorKey,
      ])
      if let error = values.ubiquitousItemUploadingError {
        let kind: String
        switch error.code {
        case CocoaError.Code.ubiquitousFileNotUploadedDueToQuota.rawValue: kind = "quota"
        case CocoaError.Code.ubiquitousFileUbiquityServerNotAvailable.rawValue,
             CocoaError.Code.ubiquitousFileUnavailable.rawValue: kind = "unavailable"
        default: kind = "other"
        }
        return ["state": "waiting", "error": kind, "message": error.localizedDescription]
      }
      if values.ubiquitousItemIsUploaded == true {
        return ["state": "uploaded", "error": nil, "message": nil]
      }
      let state = values.ubiquitousItemIsUploading == true ? "uploading" : "waiting"
      return ["state": state, "error": nil, "message": nil]
    }

    // Sets or clears "exclude from backup" on a file or folder (a file://
    // URI or a path). A folder's contents follow it.
    AsyncFunction("setExcludedFromBackup") { (uri: String, excluded: Bool) in
      var url = URL(string: uri).flatMap { $0.isFileURL ? $0 : nil } ?? URL(fileURLWithPath: uri)
      var values = URLResourceValues()
      values.isExcludedFromBackup = excluded
      try url.setResourceValues(values)
    }
  }
}
