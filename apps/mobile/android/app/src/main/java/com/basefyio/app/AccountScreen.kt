package com.basefyio.app

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.basefyio.app.core.design.BrandCard
import com.basefyio.app.core.design.BrandScaffold
import com.basefyio.app.core.design.CardColumn
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.RadiusTokens
import com.basefyio.app.core.design.SectionTitle
import com.basefyio.app.core.design.stage
import com.basefyio.app.core.network.Account
import com.basefyio.app.core.network.Team
import com.basefyio.app.core.network.TeamRole
import com.basefyio.app.core.session.AccountState
import com.basefyio.app.core.session.SessionUiState
import com.basefyio.app.core.session.SignOutState
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.LoadingRow
import com.basefyio.app.core.workspace.cardListColors
import com.basefyio.app.core.workspace.initials

@Composable
fun AccountScreen(
    state: SessionUiState,
    onRetry: () -> Unit,
    onSelectTeam: (String) -> Unit,
    onSignOut: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BrandScaffold(
        title = {
            Text(stringResource(StringsR.string.common_tabs_account), style = MaterialTheme.typography.headlineMedium)
        },
        modifier = modifier,
    ) { padding ->
        CardColumn(
            Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState()),
        ) {
            when (val account = state.account) {
                AccountState.Loading -> LoadingRow(stringResource(StringsR.string.account_loading))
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
private fun User(account: Account) {
    val tokens = LocalColorTokens.current
    BrandCard {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Box(
                modifier = Modifier
                    .sizeIn(minWidth = 64.dp, minHeight = 64.dp)
                    .clip(RoundedCornerShape(RadiusTokens.lg))
                    .stage(tokens)
                    .clearAndSetSemantics {},
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    initials(account.name, account.email), style = MaterialTheme.typography.headlineSmall, color = tokens.onStage,
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                account.name?.let {
                    Text(it, style = MaterialTheme.typography.titleLarge, modifier = Modifier.testTag("account.name"))
                }
                Text(
                    text = account.email,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (account.name == null) tokens.textPrimary else tokens.textSecondary,
                    modifier = Modifier.testTag("account.email"),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun Teams(teams: List<Team>, selected: String?, onSelect: (String) -> Unit) {
    val tokens = LocalColorTokens.current
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionTitle(stringResource(StringsR.string.account_teams), Modifier.padding(horizontal = 4.dp))
        if (teams.isEmpty()) {
            Text(
                text = stringResource(StringsR.string.account_no_teams),
                style = MaterialTheme.typography.bodyLarge,
                color = tokens.textSecondary,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
        Column(Modifier.selectableGroup(), verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap)) {
            teams.forEachIndexed { index, team ->
                val isSelected = team.id == selected
                SegmentedListItem(
                    selected = isSelected,
                    onClick = { onSelect(team.id) },
                    shapes = ListItemDefaults.segmentedShapes(index, teams.size),
                    colors = cardListColors(),
                    verticalAlignment = Alignment.CenterVertically,
                    leadingContent = { RadioButton(selected = isSelected, onClick = null) },
                    supportingContent = { Text(stringResource(team.role.title)) },
                    modifier = Modifier.testTag("account.team.${team.id}"),
                ) { Text(team.name, fontWeight = FontWeight.SemiBold) }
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
