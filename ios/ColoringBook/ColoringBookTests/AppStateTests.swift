//
//  AppStateTests.swift
//  ColoringBookTests
//
//  Tests for AppState — the global SwiftUI app state that drives routing
//  between launch, welcome, kid mode, and main tabs.
//

import XCTest
@testable import ColoringBook

@MainActor
final class AppStateTests: XCTestCase {

    private func makeAppState(
        kidModeStateStore: KidModeStateStore = InMemoryKidModeStateStore(),
        userDefaults: UserDefaults? = nil
    ) -> AppState {
        let defaults = userDefaults ?? UserDefaults(suiteName: "AppStateTests.\(UUID().uuidString)")!
        return AppState(
            enableServiceObservers: false,
            enableNetworkMonitoring: false,
            kidModeStateStore: kidModeStateStore,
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

    func testEnableKidModeActivatesIt() {
        let state = makeAppState()

        state.enableKidMode()

        XCTAssertTrue(state.isKidModeActive)
    }

    func testDisableKidModeWithDefaultCodeSucceeds() {
        let state = makeAppState()
        state.enableKidMode()

        let success = state.disableKidMode(withCode: "1234")

        XCTAssertTrue(success)
        XCTAssertFalse(state.isKidModeActive)
    }

    func testDisableKidModeWithWrongCodeFails() {
        let state = makeAppState()
        state.enableKidMode()

        let success = state.disableKidMode(withCode: "0000")

        XCTAssertFalse(success)
        XCTAssertTrue(state.isKidModeActive, "Kid mode must remain active when the parent code is incorrect")
    }

    func testDisableKidModeWithEmptyCodeFails() {
        let state = makeAppState()
        state.enableKidMode()

        XCTAssertFalse(state.disableKidMode(withCode: ""))
        XCTAssertTrue(state.isKidModeActive)
    }

    func testKidModePersistsAcrossAppStateInitializationAndRejectsMalformedCodes() {
        let suiteName = "AppStateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = InMemoryKidModeStateStore()
        let firstLaunch = makeAppState(kidModeStateStore: store, userDefaults: defaults)
        firstLaunch.enableKidMode()

        let relaunchedState = makeAppState(kidModeStateStore: store, userDefaults: defaults)
        XCTAssertTrue(relaunchedState.isKidModeActive, "Kid Mode must be restored on app launch")
        XCTAssertFalse(relaunchedState.isAuthResolved)

        defaults.set("12x4", forKey: "kidmode_parent_code")
        XCTAssertFalse(relaunchedState.disableKidMode(withCode: "12x4"), "A malformed stored code must not authenticate")

        defaults.set("8675", forKey: "kidmode_parent_code")
        for malformedCode in ["", "123", "12x4", "12 34", "１２３４"] {
            XCTAssertFalse(relaunchedState.disableKidMode(withCode: malformedCode))
        }
        XCTAssertTrue(relaunchedState.isKidModeActive, "Invalid codes must leave Kid Mode active")

        XCTAssertTrue(relaunchedState.disableKidMode(withCode: "8675"))
        XCTAssertFalse(store.isEnabled, "Successful parent unlock must clear the persisted lock")
    }

    func testKidModeFailsClosedWhenSecureStateCannotBeRead() {
        let state = makeAppState(kidModeStateStore: FailingKidModeStateStore())

        XCTAssertTrue(state.isKidModeActive)
        XCTAssertNotNil(state.kidModePersistenceError)
        XCTAssertFalse(state.disableKidMode(withCode: "1234"))
        XCTAssertTrue(state.isKidModeActive)
    }

    func testCustomParentCodePersistsAndUnlocks() {
        let suiteName = "AppStateTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer {
            defaults.removePersistentDomain(forName: suiteName)
        }
        defaults.set("8675", forKey: "kidmode_parent_code")
        let state = makeAppState(userDefaults: defaults)
        state.enableKidMode()

        XCTAssertFalse(state.disableKidMode(withCode: "1234"), "Default code should no longer unlock")
        XCTAssertTrue(state.disableKidMode(withCode: "8675"))
        XCTAssertFalse(state.isKidModeActive)
    }
}

private final class InMemoryKidModeStateStore: KidModeStateStore {
    private(set) var isEnabled = false

    func load() throws -> Bool {
        isEnabled
    }

    func save(_ enabled: Bool) throws {
        isEnabled = enabled
    }
}

private struct FailingKidModeStateStore: KidModeStateStore {
    func load() throws -> Bool {
        throw NSError(domain: "AppStateTests", code: 1)
    }

    func save(_ enabled: Bool) throws {
        throw NSError(domain: "AppStateTests", code: 1)
    }
}
