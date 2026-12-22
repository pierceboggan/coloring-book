package com.coloringbook.ai.ui.kidmode

import com.coloringbook.ai.MainDispatcherRule
import com.coloringbook.ai.service.SupabaseService
import io.mockk.mockk
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class KidModeViewModelTest {

    @get:Rule
    val mainDispatcherRule = MainDispatcherRule()

    @Test
    fun `first time setup stores a PIN and enables Kid Mode`() = runTest {
        val store = FakeKidModeSecurityStore()
        val viewModel = KidModeViewModel(store, mockk(relaxed = true))
        advanceUntilIdle()

        var configured = false
        viewModel.setPin("2468", "2468", enableKidMode = true) { configured = true }
        advanceUntilIdle()

        assertTrue(configured)
        assertTrue(viewModel.hasPin.value)
        assertTrue(viewModel.isKidModeActive.value)
        assertTrue(store.verifyPin("2468"))
    }

    @Test
    fun `known default PIN cannot unlock before setup`() = runTest {
        val viewModel = KidModeViewModel(FakeKidModeSecurityStore(), mockk(relaxed = true))
        advanceUntilIdle()
        viewModel.requestUnlock()

        viewModel.tryUnlock("1234")
        advanceUntilIdle()

        assertFalse(viewModel.isKidModeActive.value)
        assertEquals("Incorrect PIN.", viewModel.unlockError.value)
    }

    @Test
    fun `incorrect PIN keeps Kid Mode active and correct PIN unlocks it`() = runTest {
        val store = FakeKidModeSecurityStore()
        val viewModel = KidModeViewModel(store, mockk(relaxed = true))
        advanceUntilIdle()

        viewModel.setPin("2468", "2468", enableKidMode = true) {}
        advanceUntilIdle()
        viewModel.requestUnlock()

        viewModel.tryUnlock("1357")
        advanceUntilIdle()
        assertTrue(viewModel.isKidModeActive.value)
        assertEquals("Incorrect PIN.", viewModel.unlockError.value)

        viewModel.tryUnlock("2468")
        advanceUntilIdle()
        assertFalse(viewModel.isKidModeActive.value)
        assertFalse(viewModel.showUnlockDialog.value)
        assertEquals(null, viewModel.unlockError.value)
    }

    @Test
    fun `PIN setup rejects invalid or mismatched values`() = runTest {
        val store = FakeKidModeSecurityStore()
        val viewModel = KidModeViewModel(store, mockk(relaxed = true))
        advanceUntilIdle()

        viewModel.setPin("12ab", "12ab", enableKidMode = true) {}
        assertEquals("PIN must contain 4 to 12 digits.", viewModel.pinSetupError.value)

        viewModel.setPin("2468", "8642", enableKidMode = true) {}
        assertEquals("PINs do not match.", viewModel.pinSetupError.value)
        assertFalse(viewModel.hasPin.value)
        assertFalse(viewModel.isKidModeActive.value)
    }

    private class FakeKidModeSecurityStore : KidModeSecurityStore {
        private var pin: String? = null
        private var isEnabled = false

        override suspend fun getState() = KidModeSecurityState(
            isEnabled = isEnabled,
            hasPin = pin != null,
        )

        override suspend fun setPin(pin: String) {
            this.pin = pin
        }

        override suspend fun verifyPin(pin: String): Boolean = this.pin == pin

        override suspend fun setEnabled(enabled: Boolean) {
            check(!enabled || pin != null)
            isEnabled = enabled
        }
    }
}
