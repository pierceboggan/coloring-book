package com.coloringbook.ai.ui.kidmode

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.coloringbook.ai.data.model.ColoringImage
import com.coloringbook.ai.data.model.ImageStatus
import com.coloringbook.ai.service.SupabaseService
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import javax.inject.Inject

private val Context.kidModeDataStore by preferencesDataStore(name = "kid_mode_prefs")

@HiltViewModel
class KidModeViewModel @Inject constructor(
    @ApplicationContext private val context: Context,
    private val supabaseService: SupabaseService,
) : ViewModel() {

    companion object {
        private val KEY_ENABLED = booleanPreferencesKey("kid_mode_enabled")
        private val KEY_PIN = stringPreferencesKey("kid_mode_pin")
        private const val DEFAULT_PIN = "1234"
    }

    private val _isKidModeActive = MutableStateFlow(false)
    val isKidModeActive: StateFlow<Boolean> = _isKidModeActive.asStateFlow()

    private val _isKidModeStateLoaded = MutableStateFlow(false)
    val isKidModeStateLoaded: StateFlow<Boolean> = _isKidModeStateLoaded.asStateFlow()

    private val _parentPin = MutableStateFlow(DEFAULT_PIN)

    private val _images = MutableStateFlow<List<ColoringImage>>(emptyList())
    val images: StateFlow<List<ColoringImage>> = _images.asStateFlow()

    private val _currentIndex = MutableStateFlow(0)
    val currentIndex: StateFlow<Int> = _currentIndex.asStateFlow()

    private val _showUnlockDialog = MutableStateFlow(false)
    val showUnlockDialog: StateFlow<Boolean> = _showUnlockDialog.asStateFlow()

    init {
        viewModelScope.launch {
            val preferences = context.kidModeDataStore.data.first()
            _isKidModeActive.value = preferences[KEY_ENABLED] ?: false
            _parentPin.value = preferences[KEY_PIN] ?: DEFAULT_PIN
            _isKidModeStateLoaded.value = true
            if (_isKidModeActive.value) loadCompletedImages()
        }
    }

    fun enableKidMode() {
        _isKidModeActive.value = true
        viewModelScope.launch {
            context.kidModeDataStore.edit { it[KEY_ENABLED] = true }
            loadCompletedImages()
        }
    }

    fun requestUnlock() {
        _showUnlockDialog.value = true
    }

    fun dismissUnlock() {
        _showUnlockDialog.value = false
    }

    fun tryUnlock(pin: String): Boolean {
        if (!_isKidModeStateLoaded.value ||
            !_isKidModeActive.value ||
            !KidModeAccessPolicy.isValidPin(pin, _parentPin.value)
        ) {
            return false
        }

        viewModelScope.launch {
            context.kidModeDataStore.edit { it[KEY_ENABLED] = false }
            _isKidModeActive.value = false
            _showUnlockDialog.value = false
        }
        return true
    }

    fun setPin(newPin: String): Boolean {
        if (!KidModeAccessPolicy.isWellFormedPin(newPin)) {
            return false
        }

        viewModelScope.launch {
            context.kidModeDataStore.edit { it[KEY_PIN] = newPin }
            _parentPin.value = newPin
        }
        return true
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
