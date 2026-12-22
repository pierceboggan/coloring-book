package com.coloringbook.ai.ui.kidmode

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.coloringbook.ai.data.model.ColoringImage
import com.coloringbook.ai.data.model.ImageStatus
import com.coloringbook.ai.service.SupabaseService
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import javax.inject.Inject

@HiltViewModel
class KidModeViewModel @Inject constructor(
    private val securityStore: KidModeSecurityStore,
    private val supabaseService: SupabaseService,
) : ViewModel() {

    private val _isKidModeActive = MutableStateFlow(false)
    val isKidModeActive: StateFlow<Boolean> = _isKidModeActive.asStateFlow()

    private val _hasPin = MutableStateFlow(false)
    val hasPin: StateFlow<Boolean> = _hasPin.asStateFlow()

    private val _isSecurityStateLoaded = MutableStateFlow(false)
    val isSecurityStateLoaded: StateFlow<Boolean> = _isSecurityStateLoaded.asStateFlow()

    private val _images = MutableStateFlow<List<ColoringImage>>(emptyList())
    val images: StateFlow<List<ColoringImage>> = _images.asStateFlow()

    private val _currentIndex = MutableStateFlow(0)
    val currentIndex: StateFlow<Int> = _currentIndex.asStateFlow()

    private val _showUnlockDialog = MutableStateFlow(false)
    val showUnlockDialog: StateFlow<Boolean> = _showUnlockDialog.asStateFlow()

    private val _unlockError = MutableStateFlow<String?>(null)
    val unlockError: StateFlow<String?> = _unlockError.asStateFlow()

    private val _pinSetupError = MutableStateFlow<String?>(null)
    val pinSetupError: StateFlow<String?> = _pinSetupError.asStateFlow()

    private val _isSavingPin = MutableStateFlow(false)
    val isSavingPin: StateFlow<Boolean> = _isSavingPin.asStateFlow()

    init {
        viewModelScope.launch {
            try {
                val state = securityStore.getState()
                _hasPin.value = state.hasPin
                _isKidModeActive.value = state.isEnabled
                if (_isKidModeActive.value) loadCompletedImages()
            } catch (exception: Exception) {
                _pinSetupError.value =
                    exception.message ?: "Unable to load parental control settings."
            } finally {
                _isSecurityStateLoaded.value = true
            }
        }
    }

    fun enableKidMode(onEnabled: () -> Unit) {
        viewModelScope.launch {
            try {
                securityStore.setEnabled(true)
                _isKidModeActive.value = true
                loadCompletedImages()
                onEnabled()
            } catch (exception: Exception) {
                _pinSetupError.value = exception.message ?: "Unable to enable Kid Mode."
            }
        }
    }

    fun requestUnlock() {
        _showUnlockDialog.value = true
    }

    fun dismissUnlock() {
        _showUnlockDialog.value = false
        _unlockError.value = null
    }

    fun tryUnlock(pin: String) {
        _unlockError.value = null
        viewModelScope.launch {
            try {
                if (securityStore.verifyPin(pin)) {
                    securityStore.setEnabled(false)
                    _isKidModeActive.value = false
                    _showUnlockDialog.value = false
                } else {
                    _unlockError.value = "Incorrect PIN."
                }
            } catch (exception: Exception) {
                _unlockError.value =
                    exception.message ?: "Unable to verify the parent PIN. Please try again."
            }
        }
    }

    fun setPin(
        newPin: String,
        confirmation: String,
        enableKidMode: Boolean,
        onConfigured: () -> Unit,
    ) {
        _pinSetupError.value = when {
            !KidModePinPolicy.isValid(newPin) -> "PIN must contain 4 to 12 digits."
            newPin != confirmation -> "PINs do not match."
            else -> null
        }
        if (_pinSetupError.value != null) return

        viewModelScope.launch {
            _isSavingPin.value = true
            try {
                securityStore.setPin(newPin)
                _hasPin.value = true
                if (enableKidMode) {
                    securityStore.setEnabled(true)
                    _isKidModeActive.value = true
                    loadCompletedImages()
                }
                onConfigured()
            } catch (exception: Exception) {
                _pinSetupError.value =
                    exception.message ?: "Unable to securely save the parent PIN."
            } finally {
                _isSavingPin.value = false
            }
        }
    }

    fun clearPinSetupError() {
        _pinSetupError.value = null
    }

    fun nextImage() {
        if (_currentIndex.value < _images.value.size - 1) {
            _currentIndex.value++
        }
    }

    fun previousImage() {
        if (_currentIndex.value > 0) {
            _currentIndex.value--
        }
    }

    private fun loadCompletedImages() {
        viewModelScope.launch {
            try {
                val allImages = supabaseService.fetchImages()
                _images.value = allImages.filter { it.status == ImageStatus.COMPLETED }
            } catch (_: Exception) {}
        }
    }
}
