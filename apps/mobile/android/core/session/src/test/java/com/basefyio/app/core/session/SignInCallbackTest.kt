package com.basefyio.app.core.session

import com.basefyio.app.core.strings.R as StringsR
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** SPEC.md, section 8. */
class SignInCallbackTest {
    private fun SignInCallback.read(url: String) = when (val result = parse(url)) {
        is SignInCallback.Result.Code -> "code:${result.code}"
        SignInCallback.Result.Denied -> "denied"
        is SignInCallback.Result.Failed -> "failed.${result.reason.name.camelCase()}"
        null -> "ignored"
    }

    @Test
    fun readsTheSharedCases() {
        val release = SignInCallback("https://app.basefyio.com", acceptsCustomScheme = false)
        val debug = SignInCallback("https://app.basefyio.com")
        assertNull(release.customScheme)
        cases("callback").forEach {
            val url = it.text("url")!!
            assertEquals(url, it.text("release"), release.read(url))
            assertEquals(url, it.text("debug"), debug.read(url))
        }
    }

    @Test
    fun everyFailureHasItsText() {
        val expected = cases("sign-in-failures").associate { it.text("failure") to it.text("key") }
        assertEquals(expected.keys, SignInFailure.entries.map { it.name.camelCase() }.toSet())
        SignInFailure.entries.forEach {
            val name = expected.getValue(it.name.camelCase())!!.replace('.', '_')
                .replace(Regex("[A-Z]")) { letter -> "_${letter.value.lowercase()}" }
            assertEquals(StringsR.string::class.java.getField(name).getInt(null), it.message)
        }
    }
}
