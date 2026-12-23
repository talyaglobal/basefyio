package com.basefyio.app

import com.basefyio.app.core.session.SessionStore
import com.basefyio.app.core.workspace.PlannedRoutes
import java.time.Instant
import okhttp3.Interceptor

/**
 * What takes the place of the server, the storage and the clock. `replacements(…)` makes it: it is in the source set
 * of each build type, and only that of debug builds ever returns one.
 */
class Replacements(
    val server: Interceptor,
    val store: SessionStore,
    val planned: PlannedRoutes,
    val now: () -> Instant,
)
