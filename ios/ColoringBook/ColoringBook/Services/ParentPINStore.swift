//
//  ParentPINStore.swift
//  ColoringBook
//

import Foundation
import Security

protocol ParentPINStore {
    func load() throws -> String?
    func save(_ pin: String) throws
}

struct KeychainParentPINStore: ParentPINStore {
    private let service: String
    private let account = "kid-mode-parent-pin"

    init(service: String = Bundle.main.bundleIdentifier ?? "com.coloringbook.app") {
        self.service = service
    }

    func load() throws -> String? {
        var query = identityQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status != errSecItemNotFound else { return nil }
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        guard let data = result as? Data, let pin = String(data: data, encoding: .utf8) else {
            throw NSError(
                domain: "ParentPINKeychain",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "The saved parent PIN could not be read."]
            )
        }
        return pin
    }

    func save(_ pin: String) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: Data(pin.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        let status = SecItemAdd(identityQuery.merging(attributes) { _, new in new } as CFDictionary, nil)
        guard status == errSecDuplicateItem else {
            guard status == errSecSuccess else {
                throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
            }
            return
        }

        let updateStatus = SecItemUpdate(
            identityQuery as CFDictionary,
            [kSecValueData as String: Data(pin.utf8)] as CFDictionary
        )
        guard updateStatus == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(updateStatus))
        }
    }

    private var identityQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }
}
