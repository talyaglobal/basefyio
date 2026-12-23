package com.basefyio.app.core.network

import kotlinx.serialization.Serializable

/**
 * `GET /api/platform-status/public`. Only the fields the app shows. Every field has a default and
 * states stay strings, so a newer server cannot break an installed app.
 */
@Serializable
data class PlatformStatus(
    val generatedAt: String? = null,
    val overall: String? = null,
    val components: List<StatusComponent> = emptyList(),
) {
    val overallState: ServiceState get() = ServiceState.from(overall)
}

@Serializable
data class StatusComponent(
    val probe: String = "",
    val label: String = "",
    val state: String? = null,
    val last30d: AvailabilityWindow? = null,
) {
    val serviceState: ServiceState get() = ServiceState.from(state)
}

@Serializable
data class AvailabilityWindow(
    val availabilityPct: Double? = null,
)

enum class ServiceState {
    OPERATIONAL,
    DEGRADED,
    DOWN,
    UNKNOWN;

    companion object {
        fun from(value: String?): ServiceState =
            entries.firstOrNull { it.name.equals(value, ignoreCase = true) } ?: UNKNOWN
    }
}
