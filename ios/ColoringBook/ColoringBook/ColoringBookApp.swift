//
//  ColoringBookApp.swift
//  ColoringBook
//
//  AI-powered coloring book app for iOS
//

import Security
import Supabase
import SwiftUI

@main
struct ColoringBookApp: App {
    @StateObject private var appState = AppState()

    init() {
        // Initialize Sentry for error tracking and monitoring
        SentryService.shared.configure()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(appState)
        }
    }
}

/// Global app state manager
@MainActor
class AppState: ObservableObject {
    @Published var isAuthenticated = false
    @Published var currentUser: Supabase.User?
    @Published private(set) var isKidModeActive: Bool
    @Published var isOffline = false
    @Published var isAuthResolved = false
    @Published private(set) var kidModePersistenceError: String?

    private static let parentCodeKey = "kidmode_parent_code"
    private static let defaultParentCode = "1234"
    private let kidModeStateStore: KidModeStateStore
    private let userDefaults: UserDefaults

    /// The current parent code, stored in UserDefaults
    var parentCode: String {
        get {
            userDefaults.string(forKey: Self.parentCodeKey) ?? Self.defaultParentCode
        }
        set {
            userDefaults.set(newValue, forKey: Self.parentCodeKey)
        }
    }

    private var authObserverTasks: [Task<Void, Never>] = []

    init(
        enableServiceObservers: Bool = true,
        enableNetworkMonitoring: Bool = true,
        kidModeStateStore: KidModeStateStore = KeychainKidModeStateStore(),
        userDefaults: UserDefaults = .standard
    ) {
        self.kidModeStateStore = kidModeStateStore
        self.userDefaults = userDefaults
        do {
            isKidModeActive = try kidModeStateStore.load()
        } catch {
            isKidModeActive = true
            kidModePersistenceError =
                "Kid Mode could not be checked securely. The app will remain locked. \(error.localizedDescription)"
        }

        if applyUITestLaunchOverrides() {
            if enableNetworkMonitoring {
                setupNetworkMonitoring()
            }
            return
        }

        if enableServiceObservers {
            syncAuthSnapshot()
            observeAuthChanges()
        }

        if enableNetworkMonitoring {
            setupNetworkMonitoring()
        }
    }

    deinit {
        authObserverTasks.forEach { $0.cancel() }
    }

    private func syncAuthSnapshot() {
        isAuthenticated = SupabaseService.shared.isAuthenticated
        currentUser = SupabaseService.shared.currentUser
        isAuthResolved = SupabaseService.shared.isInitialSessionResolved
    }

    private func observeAuthChanges() {
        authObserverTasks.append(Task { [weak self] in
            for await authenticated in SupabaseService.shared.$isAuthenticated.values {
                self?.isAuthenticated = authenticated
            }
        })

        authObserverTasks.append(Task { [weak self] in
            for await user in SupabaseService.shared.$currentUser.values {
                self?.currentUser = user
            }
        })

        authObserverTasks.append(Task { [weak self] in
            for await resolved in SupabaseService.shared.$isInitialSessionResolved.values {
                self?.isAuthResolved = resolved
            }
        })
    }

    private func setupNetworkMonitoring() {
        Task {
            for await isConnected in NetworkMonitor.shared.$isConnected.values {
                self.isOffline = !isConnected
            }
        }
    }

    private func applyUITestLaunchOverrides() -> Bool {
        let args = ProcessInfo.processInfo.arguments

        if args.contains("--uitest-auth-loading") {
            isAuthResolved = false
            isAuthenticated = false
            return true
        }

        if args.contains("--uitest-authenticated") {
            isAuthResolved = true
            isAuthenticated = true
            return true
        }

        if args.contains("--uitest-unauthenticated") {
            isAuthResolved = true
            isAuthenticated = false
            return true
        }

        return false
    }

    func enableKidMode() {
        isKidModeActive = true
        persistKidModeState(true)
    }

    func disableKidMode(withCode code: String) -> Bool {
        guard Self.isValidParentCode(code), Self.isValidParentCode(parentCode), code == parentCode else {
            return false
        }

        do {
            try kidModeStateStore.save(false)
            isKidModeActive = false
            kidModePersistenceError = nil
            return true
        } catch {
            kidModePersistenceError =
                "Kid Mode could not be unlocked securely. The app will remain locked. \(error.localizedDescription)"
            return false
        }
    }

    static func isValidParentCode(_ code: String) -> Bool {
        code.range(of: #"\A[0-9]{4,}\z"#, options: .regularExpression) != nil
    }

    func clearKidModePersistenceError() {
        kidModePersistenceError = nil
    }

    private func persistKidModeState(_ enabled: Bool) {
        do {
            try kidModeStateStore.save(enabled)
            kidModePersistenceError = nil
        } catch {
            kidModePersistenceError =
                "Kid Mode could not be saved securely. The app will remain locked. \(error.localizedDescription)"
        }
    }
}

protocol KidModeStateStore {
    func load() throws -> Bool
    func save(_ enabled: Bool) throws
}

struct KeychainKidModeStateStore: KidModeStateStore {
    private let service: String
    private let account = "kid-mode-enabled"

    init(service: String = Bundle.main.bundleIdentifier ?? "com.coloringbook.app") {
        self.service = service
    }

    func load() throws -> Bool {
        var query = identityQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status != errSecItemNotFound else { return false }
        guard status == errSecSuccess else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        guard let data = result as? Data, data.count == 1, let value = data.first, value <= 1 else {
            throw NSError(
                domain: "KidModeKeychain",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "The saved Kid Mode setting is malformed."]
            )
        }
        return value == 1
    }

    func save(_ enabled: Bool) throws {
        if !enabled {
            let status = SecItemDelete(identityQuery as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else {
                throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
            }
            return
        }

        let attributes: [String: Any] = [
            kSecValueData as String: Data([1]),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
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
            [kSecValueData as String: Data([1])] as CFDictionary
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
