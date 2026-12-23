package com.basefyio.app.core.session

import androidx.annotation.StringRes
import com.basefyio.app.core.network.ApiException
import com.basefyio.app.core.network.ErrorCode
import com.basefyio.app.core.strings.R as StringsR
import java.io.IOException

/** Why a sign-in did not work, as far as the user can do something about it. */
enum class SignInFailure(@get:StringRes val message: Int) {
    // The request that starts a sign-in failed.
    OFFLINE(StringsR.string.sign_in_failed_offline),
    BUSY(StringsR.string.sign_in_failed_busy),
    UNAVAILABLE(StringsR.string.sign_in_failed_unavailable),

    // The page ended with an error.
    ACCOUNT_LOCKED(StringsR.string.sign_in_failed_account_locked),
    TOO_MANY_ATTEMPTS(StringsR.string.sign_in_failed_too_many_attempts),
    WRONG_ACCOUNT(StringsR.string.sign_in_failed_wrong_account),
    NO_SIGN_IN_METHOD(StringsR.string.sign_in_failed_no_sign_in_method),

    /** Everything else, including what this version does not know. */
    OTHER(StringsR.string.sign_in_failed_other);

    companion object {
        /** For the request that starts a sign-in. */
        fun from(error: Exception): SignInFailure = when {
            error is IOException -> OFFLINE
            error is ApiException && error.code == ErrorCode.RATE_LIMITED -> BUSY
            error is ApiException && error.code == ErrorCode.UNAVAILABLE -> UNAVAILABLE
            else -> OTHER
        }

        /** For `error` in the callback address. */
        fun fromCallback(error: String?): SignInFailure = when (error) {
            "account_locked" -> ACCOUNT_LOCKED
            "too_many_attempts" -> TOO_MANY_ATTEMPTS
            "wrong_account" -> WRONG_ACCOUNT
            "no_sign_in_method" -> NO_SIGN_IN_METHOD
            else -> OTHER
        }
    }
}
