package com.coloringbook.ai.ui.kidmode

import com.coloringbook.ai.ui.auth.AuthState
import com.coloringbook.ai.ui.navigation.Screen
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class KidModeAccessPolicyTest {
    @Test
    fun rootDestinationWaitsForPersistedStateAndStartsLockedWhenEnabled() {
        assertEquals(
            null,
            KidModeAccessPolicy.resolveRootDestination(
                authState = AuthState.Authenticated,
                isKidModeStateLoaded = false,
                isKidModeActive = false,
            ),
        )
        assertEquals(
            Screen.KidMode.route,
            KidModeAccessPolicy.resolveRootDestination(
                authState = AuthState.Authenticated,
                isKidModeStateLoaded = true,
                isKidModeActive = true,
            ),
        )
    }

    @Test
    fun backIsConsumedOnlyAfterKidModeStateIsLoadedAndEnabled() {
        assertFalse(KidModeAccessPolicy.shouldConsumeBack(isKidModeStateLoaded = false, isKidModeActive = true))
        assertFalse(KidModeAccessPolicy.shouldConsumeBack(isKidModeStateLoaded = true, isKidModeActive = false))
        assertTrue(KidModeAccessPolicy.shouldConsumeBack(isKidModeStateLoaded = true, isKidModeActive = true))
    }

    @Test
    fun lockedNavigationAllowsOnlyKidModeAndItsColoringCanvas() {
        assertTrue(KidModeAccessPolicy.isRouteAllowedWhileLocked(Screen.KidMode.route, false))
        assertTrue(KidModeAccessPolicy.isRouteAllowedWhileLocked(Screen.Canvas.route, true))
        assertFalse(KidModeAccessPolicy.isRouteAllowedWhileLocked(Screen.Canvas.route, false))
        assertFalse(KidModeAccessPolicy.isRouteAllowedWhileLocked(Screen.Main.route, false))
    }

    @Test
    fun unlockRequiresExactWellFormedPin() {
        assertTrue(KidModeAccessPolicy.isValidPin("1234", "1234"))
        assertFalse(KidModeAccessPolicy.isValidPin("0000", "1234"))
        assertFalse(KidModeAccessPolicy.isValidPin("123", "1234"))
        assertFalse(KidModeAccessPolicy.isValidPin("12345", "1234"))
        assertFalse(KidModeAccessPolicy.isValidPin("12a4", "1234"))
        assertFalse(KidModeAccessPolicy.isValidPin("1234", "12x4"))
    }
}
