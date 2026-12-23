package com.basefyio.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.session.SignInState
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.strings.R as StringsR

/** The only screen without a session. */
@Composable
fun SignInScreen(state: SignInState, onSignIn: () -> Unit, modifier: Modifier = Modifier) {
    Scaffold(modifier = modifier) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .wrapContentWidth(Alignment.CenterHorizontally)
                .widthIn(max = 448.dp)
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(32.dp, Alignment.CenterVertically),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text(
                    text = stringResource(StringsR.string.sign_in_title),
                    style = MaterialTheme.typography.headlineLarge,
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .testTag("signIn.title")
                        .semantics { heading() },
                )
                Text(
                    text = stringResource(StringsR.string.sign_in_message),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
            when (state) {
                SignInState.Idle -> StartButtons(onSignIn)
                SignInState.WaitingForBrowser -> Progress(stringResource(StringsR.string.sign_in_waiting))
                SignInState.Exchanging -> Progress(stringResource(StringsR.string.sign_in_exchanging))
                SignInState.Denied -> {
                    Text(
                        text = stringResource(StringsR.string.sign_in_denied),
                        style = MaterialTheme.typography.bodyLarge,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.testTag("signIn.denied"),
                    )
                    StartButtons(onSignIn)
                }
                is SignInState.Failed -> {
                    FailureText(stringResource(state.reason.message), Modifier.testTag("signIn.failed"))
                    Button(
                        onClick = onSignIn,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("signIn.retry"),
                    ) { Text(stringResource(StringsR.string.common_retry)) }
                }
            }
        }
    }
}

@Composable
private fun StartButtons(onSignIn: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Button(
            onClick = onSignIn,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("signIn.signIn"),
        ) { Text(stringResource(StringsR.string.sign_in_sign_in)) }
        OutlinedButton(
            onClick = onSignIn,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("signIn.createAccount"),
        ) { Text(stringResource(StringsR.string.sign_in_create_account)) }
    }
}

@Composable
private fun Progress(text: String) {
    Column(
        modifier = Modifier
            .testTag("signIn.progress")
            .semantics(mergeDescendants = true) {},
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CircularProgressIndicator(Modifier.size(32.dp))
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Icon plus text, so the failure never depends on colour alone. */
@Composable
internal fun FailureText(text: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            painter = painterResource(DesignR.drawable.ic_error),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(24.dp),
        )
        Text(text = text, style = MaterialTheme.typography.bodyLarge)
    }
}
