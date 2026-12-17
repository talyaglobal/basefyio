package com.basefyio

/**
 * An HTTP or transport failure, with what the API said about it.
 *
 * [message] is the API's `message` field when there is one (a string, or a list of validation messages joined with
 * "; "), otherwise "Request failed with status N". [status] is the HTTP status, or null for a transport failure.
 */
public open class BasefyioException(
    message: String,
    public val status: Int? = null,
    public val code: String? = null,
    public val details: String? = null,
    cause: Throwable? = null,
) : Exception(message, cause) {
    override val message: String get() = super.message ?: ""

    override fun toString(): String =
        "${this::class.simpleName}: $message" + (status?.let { " (status $it)" } ?: "")
}
