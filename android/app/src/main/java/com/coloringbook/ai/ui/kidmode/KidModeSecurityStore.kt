package com.coloringbook.ai.ui.kidmode

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.first
import java.nio.charset.StandardCharsets
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.inject.Inject
import javax.inject.Singleton

private val Context.kidModeDataStore by preferencesDataStore(name = "kid_mode_prefs")

private val KEY_ENABLED = booleanPreferencesKey("kid_mode_enabled")
private val KEY_LEGACY_PIN = stringPreferencesKey("kid_mode_pin")
private val KEY_ENCRYPTED_PIN = stringPreferencesKey("kid_mode_pin_encrypted")

data class KidModeSecurityState(
    val isEnabled: Boolean,
    val hasPin: Boolean,
)

interface KidModeSecurityStore {
    suspend fun getState(): KidModeSecurityState
    suspend fun setPin(pin: String)
    suspend fun verifyPin(pin: String): Boolean
    suspend fun setEnabled(enabled: Boolean)
}

@Singleton
class AndroidKidModeSecurityStore @Inject constructor(
    @ApplicationContext private val context: Context,
) : KidModeSecurityStore {

    override suspend fun getState(): KidModeSecurityState {
        val preferences = context.kidModeDataStore.edit { values ->
            // Older versions stored PINs in plaintext. Require setup again rather than trusting them.
            values.remove(KEY_LEGACY_PIN)
            val encryptedPin = values[KEY_ENCRYPTED_PIN]
            val hasUsablePin = if (encryptedPin.isNullOrBlank()) {
                false
            } else {
                try {
                    decrypt(encryptedPin)
                    true
                } catch (exception: Exception) {
                    Log.e(TAG, "Stored Kid Mode PIN is unavailable; setup is required again.", exception)
                    values.remove(KEY_ENCRYPTED_PIN)
                    false
                }
            }
            if (!hasUsablePin) {
                values[KEY_ENABLED] = false
            }
        }
        return KidModeSecurityState(
            isEnabled = preferences[KEY_ENABLED] ?: false,
            hasPin = !preferences[KEY_ENCRYPTED_PIN].isNullOrBlank(),
        )
    }

    override suspend fun setPin(pin: String) {
        require(KidModePinPolicy.isValid(pin)) { "PIN must contain 4 to 12 digits." }
        val encryptedPin = encrypt(pin)
        context.kidModeDataStore.edit { it[KEY_ENCRYPTED_PIN] = encryptedPin }
    }

    override suspend fun verifyPin(pin: String): Boolean {
        if (!KidModePinPolicy.isValid(pin)) return false
        val encryptedPin = context.kidModeDataStore.data.first()[KEY_ENCRYPTED_PIN] ?: return false
        val storedPin = decrypt(encryptedPin)
        return MessageDigest.isEqual(
            storedPin.toByteArray(StandardCharsets.UTF_8),
            pin.toByteArray(StandardCharsets.UTF_8),
        )
    }

    override suspend fun setEnabled(enabled: Boolean) {
        context.kidModeDataStore.edit { values ->
            if (enabled && values[KEY_ENCRYPTED_PIN].isNullOrBlank()) {
                throw IllegalStateException("Set up a parent PIN before enabling Kid Mode.")
            }
            values[KEY_ENABLED] = enabled
        }
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(value.toByteArray(StandardCharsets.UTF_8))
        return "${Base64.encodeToString(cipher.iv, Base64.NO_WRAP)}:${
            Base64.encodeToString(encrypted, Base64.NO_WRAP)
        }"
    }

    private fun decrypt(value: String): String {
        val parts = value.split(':', limit = 2)
        require(parts.size == 2) { "Stored parent PIN is invalid." }
        val iv = Base64.decode(parts[0], Base64.NO_WRAP)
        val encrypted = Base64.decode(parts[1], Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
        return String(cipher.doFinal(encrypted), StandardCharsets.UTF_8)
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }

        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE).run {
            init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build(),
            )
            generateKey()
        }
    }

    private companion object {
        const val ANDROID_KEY_STORE = "AndroidKeyStore"
        const val KEY_ALIAS = "coloring_book_kid_mode_pin"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val GCM_TAG_LENGTH_BITS = 128
        const val TAG = "KidModeSecurityStore"
    }
}

internal object KidModePinPolicy {
    fun isValid(pin: String): Boolean = pin.matches(Regex("[0-9]{4,12}"))
}
