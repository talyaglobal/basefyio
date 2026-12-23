package com.basefyio.app

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.network.Account
import com.basefyio.app.core.network.Team
import com.basefyio.app.core.network.TeamRole
import com.basefyio.app.core.session.AccountState
import com.basefyio.app.core.session.SessionUiState
import com.basefyio.app.core.session.SignOutState
import com.basefyio.app.core.strings.R as StringsR

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AccountScreen(
    state: SessionUiState,
    onRetry: () -> Unit,
    onSelectTeam: (String) -> Unit,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Scaffold(
        modifier = modifier,
        topBar = { TopAppBar(title = { Text(stringResource(StringsR.string.common_tabs_account)) }) },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .wrapContentWidth(Alignment.CenterHorizontally)
                .widthIn(max = 640.dp)
                .padding(horizontal = 16.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            when (val account = state.account) {
                AccountState.Loading -> Loading()
                AccountState.Failed -> Failure(
                    message = stringResource(StringsR.string.account_load_failed),
                    tag = "account.loadFailed",
                    retryTag = "account.retry",
                    onRetry = onRetry,
                )
                is AccountState.Loaded -> {
                    User(account.account)
                    Teams(account.account.teams, state.teamId, onSelectTeam)
                }
            }
            SignOut(state.signOut, onSignOut)
            Text(
                text = stringResource(
                    StringsR.string.account_version,
                    BuildConfig.VERSION_NAME,
                    BuildConfig.VERSION_CODE.toString(),
                ),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.testTag("account.version"),
            )
        }
    }
}

@Composable
private fun Loading() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        CircularProgressIndicator(Modifier.size(24.dp))
        Text(
            text = stringResource(StringsR.string.account_loading),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun Section(content: @Composable ColumnScope.() -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
        border = CardDefaults.outlinedCardBorder(),
        modifier = Modifier.fillMaxWidth(),
        content = content,
    )
}

@Composable
private fun User(account: Account) = Section {
    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        account.name?.let {
            Text(it, style = MaterialTheme.typography.titleMedium, modifier = Modifier.testTag("account.name"))
        }
        Text(account.email, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.testTag("account.email"))
    }
}

@Composable
private fun Teams(teams: List<Team>, selected: String?, onSelect: (String) -> Unit) = Section {
    Text(
        text = stringResource(StringsR.string.account_teams),
        style = MaterialTheme.typography.titleMedium,
        modifier = Modifier
            .padding(start = 16.dp, top = 16.dp, end = 16.dp, bottom = 8.dp)
            .semantics { heading() },
    )
    if (teams.isEmpty()) {
        Text(
            text = stringResource(StringsR.string.account_no_teams),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
        )
    }
    Column(Modifier.selectableGroup()) {
        teams.forEach { team ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("account.team.${team.id}")
                    .selectable(selected = team.id == selected, role = Role.RadioButton) { onSelect(team.id) }
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                RadioButton(selected = team.id == selected, onClick = null)
                Column {
                    Text(team.name, style = MaterialTheme.typography.bodyLarge)
                    Text(
                        text = stringResource(team.role.title),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@Composable
private fun SignOut(state: SignOutState, onSignOut: () -> Unit) {
    var asks by rememberSaveable { mutableStateOf(false) }
    when (state) {
        SignOutState.IDLE -> OutlinedButton(
            onClick = { asks = true },
            colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("account.signOut"),
        ) { Text(stringResource(StringsR.string.account_sign_out)) }
        SignOutState.RUNNING -> Text(
            text = stringResource(StringsR.string.account_signing_out),
            style = MaterialTheme.typography.bodyLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        SignOutState.FAILED -> Failure(
            message = stringResource(StringsR.string.account_sign_out_failed),
            tag = "account.signOutFailed",
            retryTag = "account.signOutRetry",
            onRetry = onSignOut,
        )
    }
    if (asks) {
        AlertDialog(
            onDismissRequest = { asks = false },
            text = {
                Text(
                    stringResource(StringsR.string.account_sign_out_confirm),
                    style = MaterialTheme.typography.bodyLarge,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        asks = false
                        onSignOut()
                    },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.testTag("account.signOutConfirm"),
                ) { Text(stringResource(StringsR.string.account_sign_out)) }
            },
            dismissButton = {
                TextButton(onClick = { asks = false }, modifier = Modifier.testTag("account.signOutCancel")) {
                    Text(stringResource(StringsR.string.common_cancel))
                }
            },
        )
    }
}

@Composable
private fun Failure(message: String, tag: String, retryTag: String, onRetry: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        FailureText(
            message,
            Modifier
                .weight(1f)
                .testTag(tag),
        )
        OutlinedButton(onClick = onRetry, modifier = Modifier.testTag(retryTag)) {
            Text(stringResource(StringsR.string.common_retry))
        }
    }
}

@get:StringRes
private val TeamRole.title: Int
    get() = when (this) {
        TeamRole.OWNER -> StringsR.string.account_role_owner
        TeamRole.ADMIN -> StringsR.string.account_role_admin
        TeamRole.MEMBER -> StringsR.string.account_role_member
    }
