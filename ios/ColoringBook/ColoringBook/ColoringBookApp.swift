//
//  ColoringBookApp.swift
//  ColoringBook
//
//  AI-powered coloring book app for iOS
//

import SwiftUI
import Supabase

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
    @Published var isKidModeActive = false
    @Published var isOffline = false
    @Published var isAuthResolved = false
    @Published private(set) var isParentPINConfigured = false
    @Published var parentPINError: String?

    private static let parentCodeKey = "kidmode_parent_code"
    private var authObserverTasks: [Task<Void, Never>] = []
    private let parentPINStore: ParentPINStore
    private let userDefaults: UserDefaults

    init(
        enableServiceObservers: Bool = true,
        enableNetworkMonitoring: Bool = true,
        parentPINStore: ParentPINStore = KeychainParentPINStore(),
        userDefaults: UserDefaults = .standard
    ) {
        self.parentPINStore = parentPINStore
        self.userDefaults = userDefaults
        loadParentPINConfiguration()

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
        guard isParentPINConfigured else {
            parentPINError = "Set up a parent PIN in Settings before enabling Kid Mode."
            return
        }
        isKidModeActive = true
    }

    func disableKidMode(withCode code: String) -> Bool {
        guard isParentPINConfigured, Self.isValidParentPIN(code) else {
            return false
        }

        do {
            guard try parentPINStore.load() == code else { return false }
            isKidModeActive = false
            return true
        } catch {
            parentPINError = "The parent PIN could not be verified securely. Try again when your device is unlocked."
            return false
        }
    }

    func configureParentPIN(_ pin: String, confirmation: String) -> Bool {
        guard Self.isValidParentPIN(pin), pin != "1234" else {
            parentPINError = "Choose a PIN with at least four digits. The old default PIN is no longer allowed."
            return false
        }
        guard pin == confirmation else {
            parentPINError = "The PINs do not match."
            return false
        }

        do {
            try parentPINStore.save(pin)
            isParentPINConfigured = true
            parentPINError = nil
            return true
        } catch {
            parentPINError = "The parent PIN could not be saved securely. Try again when your device is unlocked."
            return false
        }
    }

    func clearParentPINError() {
        parentPINError = nil
    }

    static func isValidParentPIN(_ pin: String) -> Bool {
        pin.range(of: #"\A[0-9]{4,}\z"#, options: .regularExpression) != nil
    }

    private func loadParentPINConfiguration() {
        do {
            if let storedPIN = try parentPINStore.load() {
                userDefaults.removeObject(forKey: Self.parentCodeKey)
                isParentPINConfigured = Self.isValidParentPIN(storedPIN) && storedPIN != "1234"
                return
            }

            guard let legacyPIN = userDefaults.string(forKey: Self.parentCodeKey) else { return }
            if Self.isValidParentPIN(legacyPIN), legacyPIN != "1234" {
                try parentPINStore.save(legacyPIN)
                isParentPINConfigured = true
            }
            userDefaults.removeObject(forKey: Self.parentCodeKey)
        } catch {
            parentPINError = "The parent PIN could not be loaded from secure storage. Try again when your device is unlocked."
        }
    }
}
