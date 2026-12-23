package com.basefyio.app.core.session

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.datastore.core.DataStore
import androidx.datastore.core.handlers.ReplaceFileCorruptionHandler
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStoreFile
import java.security.InvalidKeyException
import java.security.KeyStore
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

enum class SessionItem {
    REFRESH_TOKEN,

    /** Kept after signing out, so the next sign-in continues the same entry in the user's list of devices. */
    DEVICE_ID,

    /** Of the sign-in that is open in the browser: Android may end the app while the browser is in front. */
    PENDING_NONCE,
    TEAM_ID,
}

/** Keeps the session on this device. */
interface SessionStore {
    /**
     * Null when nothing is stored. Throws when the storage cannot be read right now, which says nothing about
     * whether something is stored.
     */
    suspend fun read(item: SessionItem): String?

    /** Null removes the item. */
    suspend fun write(item: SessionItem, value: String?)
}

/** A DataStore whose values are encrypted with a key that never leaves the Android Keystore. */
class KeystoreStore(private val file: DataStore<Preferences>, private val keyAlias: String) : SessionStore {
    override suspend fun read(item: SessionItem): String? {
        val sealed = file.data.first()[item.key] ?: return null
        return withContext(Dispatchers.IO) { open(sealed, item) }
    }

    override suspend fun write(item: SessionItem, value: String?) {
        val sealed = value?.let { withContext(Dispatchers.IO) { seal(it, item) } }
        file.edit { if (sealed == null) it.remove(item.key) else it[item.key] = sealed }
    }

    private val SessionItem.key get() = stringPreferencesKey(name)

    private fun seal(value: String, item: SessionItem): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key() ?: createKey())
        cipher.updateAAD(item.name.toByteArray())
        return Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()))
    }

    /** Null when the value can never be read again. Other Keystore failures pass and are thrown. */
    private fun open(sealed: String, item: SessionItem): String? = try {
        val bytes = Base64.getDecoder().decode(sealed)
        key()?.let { key ->
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
            cipher.updateAAD(item.name.toByteArray())
            String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
        }
    } catch (_: AEADBadTagException) {
        null
    } catch (_: InvalidKeyException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun key(): SecretKey? =
        KeyStore.getInstance(PROVIDER).apply { load(null) }.getKey(keyAlias, null) as SecretKey?

    private fun createKey(): SecretKey =
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).apply {
            init(
                KeyGenParameterSpec.Builder(
                    keyAlias,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
        }.generateKey()

    companion object {
        private const val PROVIDER = "AndroidKeyStore"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val TAG_BITS = 128

        /** Only one store per [name] may exist in the process. */
        fun create(context: Context, name: String = "session"): KeystoreStore = KeystoreStore(
            file = PreferenceDataStoreFactory.create(
                corruptionHandler = ReplaceFileCorruptionHandler { emptyPreferences() },
            ) { context.applicationContext.preferencesDataStoreFile(name) },
            keyAlias = "com.basefyio.app.$name",
        )
    }
}
