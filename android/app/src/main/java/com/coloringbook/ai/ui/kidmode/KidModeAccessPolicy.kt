package com.coloringbook.ai.ui.kidmode

import com.coloringbook.ai.ui.auth.AuthState
import com.coloringbook.ai.ui.navigation.Screen

internal object KidModeAccessPolicy {
    fun resolveRootDestination(
        authState: AuthState,
        isKidModeStateLoaded: Boolean,
        isKidModeActive: Boolean,
    ): String? {
        if (!isKidModeStateLoaded) return null
        if (isKidModeActive) return Screen.KidMode.route

        return when (authState) {
            is AuthState.Loading, is AuthState.Unauthenticated -> Screen.Welcome.route
            is AuthState.Authenticated -> Screen.Main.route
        }
    }

    fun shouldConsumeBack(isKidModeStateLoaded: Boolean, isKidModeActive: Boolean): Boolean =
        isKidModeStateLoaded && isKidModeActive

    fun isRouteAllowedWhileLocked(currentRoute: String?, isKidModeCanvas: Boolean): Boolean =
        currentRoute == Screen.KidMode.route || (currentRoute == Screen.Canvas.route && isKidModeCanvas)

    fun isWellFormedPin(pin: String): Boolean = PIN_PATTERN.matches(pin)

    fun isValidPin(pin: String, storedPin: String): Boolean =
        isWellFormedPin(pin) && isWellFormedPin(storedPin) && pin == storedPin

    private val PIN_PATTERN = Regex("[0-9]{4}")
}
