import Foundation
import Security

/// Keeps the secrets of the session on this device.
public protocol SessionStore: Sendable {
    /// `nil` when nothing is stored. Throws when the storage cannot be read right now, which says nothing about
    /// whether something is stored.
    func read(_ item: SessionItem) throws -> String?
    /// `nil` removes the item.
    func write(_ value: String?, to item: SessionItem) throws
}

public enum SessionItem: String, Sendable, CaseIterable {
    case refreshToken
    /// Kept after signing out, so the next sign-in continues the same entry in the user's list of devices.
    case deviceID
}

/// The Keychain. The items stay on this device and are readable once it has been unlocked after a restart.
public struct KeychainStore: SessionStore {
    public struct Failure: Error {
        public let status: OSStatus
    }

    private let service: String

    public init(service: String = "com.basefyio.app.session") {
        self.service = service
    }

    private func query(_ item: SessionItem) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: item.rawValue]
    }

    public func read(_ item: SessionItem) throws -> String? {
        var query = query(item)
        query[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure(status: status) }
        return String(decoding: data, as: UTF8.self)
    }

    public func write(_ value: String?, to item: SessionItem) throws {
        guard let value else {
            let status = SecItemDelete(query(item) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure(status: status) }
            return
        }
        let data = [kSecValueData: Data(value.utf8)] as [CFString: Any]
        var status = SecItemUpdate(query(item) as CFDictionary, data as CFDictionary)
        if status == errSecItemNotFound {
            var new = query(item).merging(data) { $1 }
            new[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(new as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure(status: status) }
    }
}
