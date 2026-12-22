//
//  AppStateTests.swift
//  ColoringBookTests
//
//  Tests for AppState — the global SwiftUI app state that drives routing
//  between launch, welcome, kid mode, and main tabs.
//

import XCTest
@testable import ColoringBook

private final class InMemoryParentPINStore: ParentPINStore {
    var pin: String?

    func load() throws -> String? {
        pin
    }

    func save(_ pin: String) throws {
        self.pin = pin
    }
}

@MainActor
final class AppStateTests: XCTestCase {

    private func makeAppState(
        parentPINStore: ParentPINStore = InMemoryParentPINStore(),
        userDefaults: UserDefaults? = nil
    ) -> AppState {
        let suiteName = "AppStateTests.\(UUID().uuidString)"
        let defaults = userDefaults ?? UserDefaults(suiteName: suiteName)!
        if userDefaults == nil {
            addTeardownBlock {
                defaults.removePersistentDomain(forName: suiteName)
            }
        }
        return AppState(
            enableServiceObservers: false,
            enableNetworkMonitoring: false,
            parentPINStore: parentPINStore,
            userDefaults: defaults
        )
    }

    // MARK: - Initial state

    func testInitialStateIsUnresolvedAndUnauthenticated() {
        let state = makeAppState()

        XCTAssertFalse(state.isAuthResolved, "App should start in 'unresolved' so launch screen is shown")
        XCTAssertFalse(state.isAuthenticated)
        XCTAssertNil(state.currentUser)
        XCTAssertFalse(state.isKidModeActive)
        XCTAssertFalse(state.isOffline)
        XCTAssertFalse(state.isParentPINConfigured)
    }

    // MARK: - Auth bootstrap

    func testAuthResolvedFlipsIndependentlyOfAuthentication() {
        let state = makeAppState()

        state.isAuthResolved = true

        XCTAssertTrue(state.isAuthResolved)
        XCTAssertFalse(state.isAuthenticated, "Resolving the session should not implicitly authenticate the user")
    }

    func testAuthenticatingTransitionsToAuthenticatedState() {
        let state = makeAppState()

        state.isAuthResolved = true
        state.isAuthenticated = true

        XCTAssertTrue(state.isAuthResolved)
        XCTAssertTrue(state.isAuthenticated)
    }

    // MARK: - Kid mode

    func testFirstTimeSetupRequiresAParentPINBeforeKidModeCanBeEnabled() {
        let state = makeAppState()

        state.enableKidMode()

        XCTAssertFalse(state.isKidModeActive)
        XCTAssertNotNil(state.parentPINError)
        XCTAssertTrue(state.configureParentPIN("8675", confirmation: "8675"))
        XCTAssertTrue(state.isParentPINConfigured)

        state.enableKidMode()
        XCTAssertTrue(state.isKidModeActive)
    }

    func testCorrectPINUnlocksAndIncorrectPINDoesNot() {
        let store = InMemoryParentPINStore()
        let state = makeAppState(parentPINStore: store)
        XCTAssertTrue(state.configureParentPIN("8675", confirmation: "8675"))
        state.enableKidMode()

        XCTAssertFalse(state.disableKidMode(withCode: "0000"))
        XCTAssertTrue(state.isKidModeActive, "Kid mode must remain active when the parent PIN is incorrect")
        XCTAssertTrue(state.disableKidMode(withCode: "8675"))
        XCTAssertFalse(state.isKidModeActive)
    }

    func testDisableKidModeWithEmptyCodeFails() {
        let state = makeAppState(parentPINStore: InMemoryParentPINStore())
        XCTAssertTrue(state.configureParentPIN("8675", confirmation: "8675"))
        state.enableKidMode()

        XCTAssertFalse(state.disableKidMode(withCode: ""))
        XCTAssertTrue(state.isKidModeActive)
    }

    func testLegacyDefaultPINIsRemovedAndRequiresSetup() {
        let suiteName = "AppStateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        defaults.set("1234", forKey: "kidmode_parent_code")
        let state = makeAppState(parentPINStore: InMemoryParentPINStore(), userDefaults: defaults)

        XCTAssertFalse(state.isParentPINConfigured)
        XCTAssertNil(defaults.string(forKey: "kidmode_parent_code"))
        XCTAssertFalse(state.disableKidMode(withCode: "1234"))
    }

    func testLegacyCustomPINMigratesToSecureStore() {
        let suiteName = "AppStateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        defaults.set("8675", forKey: "kidmode_parent_code")
        let store = InMemoryParentPINStore()
        let state = makeAppState(parentPINStore: store, userDefaults: defaults)

        XCTAssertTrue(state.isParentPINConfigured)
        XCTAssertEqual(store.pin, "8675")
        XCTAssertNil(defaults.string(forKey: "kidmode_parent_code"))
        state.enableKidMode()

        XCTAssertTrue(state.isKidModeActive)
        XCTAssertTrue(state.disableKidMode(withCode: "8675"))
        XCTAssertFalse(state.isKidModeActive)
    }

    func testKnownDefaultPINCannotBeConfigured() {
        let state = makeAppState(parentPINStore: InMemoryParentPINStore())

        XCTAssertFalse(state.configureParentPIN("1234", confirmation: "1234"))
        XCTAssertFalse(state.isParentPINConfigured)
    }
}
