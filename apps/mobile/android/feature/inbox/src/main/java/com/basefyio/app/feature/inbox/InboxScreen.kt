package com.basefyio.app.feature.inbox

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.basefyio.app.core.design.BrandScaffold
import com.basefyio.app.core.design.EmptyState
import com.basefyio.app.core.design.LoadFailure
import com.basefyio.app.core.design.LocalColorTokens
import com.basefyio.app.core.design.R as DesignR
import com.basefyio.app.core.design.SectionTitle
import com.basefyio.app.core.network.Notice
import com.basefyio.app.core.network.NoticeCategory
import com.basefyio.app.core.strings.R as StringsR
import com.basefyio.app.core.workspace.Content
import com.basefyio.app.core.workspace.Loader
import com.basefyio.app.core.workspace.LoadingRow
import com.basefyio.app.core.workspace.NoticeFilter
import com.basefyio.app.core.workspace.NoticeGroup
import com.basefyio.app.core.workspace.NoticeText
import com.basefyio.app.core.workspace.NoticeTile
import com.basefyio.app.core.workspace.StaleNotice
import com.basefyio.app.core.workspace.WorkspaceModel
import com.basefyio.app.core.workspace.cardListColors
import com.basefyio.app.core.workspace.currentLocale
import com.basefyio.app.core.workspace.inboxOf
import com.basefyio.app.core.workspace.noticeDescription
import com.basefyio.app.core.workspace.numberText
import com.basefyio.app.core.workspace.title
import java.time.Instant
import kotlinx.coroutines.launch

/** The rules of this screen are in `apps/mobile/SPEC.md`, section 16. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxScreen(inbox: Loader<List<Notice>>, workspace: WorkspaceModel, onOpenProject: (String) -> Unit) {
    val state by inbox.state.collectAsStateWithLifecycle()
    var category by rememberSaveable { mutableStateOf<NoticeCategory?>(null) }
    LaunchedEffect(inbox) { inbox.loadIfNeeded() }

    BrandScaffold(title = {
        Text(stringResource(StringsR.string.common_tabs_inbox), style = MaterialTheme.typography.headlineMedium)
    }) { padding ->
        PullToRefreshBox(
            isRefreshing = state.loading && state.value != null,
            onRefresh = { inbox.refresh() },
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            when (val content = state.content) {
                Content.Loading -> LoadingRow(
                    stringResource(StringsR.string.inbox_loading), Modifier.padding(24.dp),
                )
                Content.Failed -> LoadFailure(
                    message = stringResource(StringsR.string.inbox_load_failed),
                    retry = stringResource(StringsR.string.common_retry),
                    tag = "inbox.loadFailed",
                    onRetry = { inbox.refresh() },
                )
                is Content.Loaded -> if (content.value.isEmpty()) {
                    EmptyState(
                        icon = painterResource(DesignR.drawable.ic_inbox),
                        title = stringResource(StringsR.string.inbox_empty_title),
                        description = stringResource(StringsR.string.inbox_empty_message),
                        titleModifier = Modifier.testTag("inbox.empty"),
                    )
                } else {
                    Notices(
                        notices = content.value,
                        category = category,
                        now = workspace.now(),
                        onSelect = { category = it },
                        onMarkRead = workspace::markRead,
                        onOpenProject = onOpenProject,
                        stale = if (content.couldNotRefresh) {
                            { StaleNotice(content.at, workspace.now(), state.loading) { inbox.refresh() } }
                        } else {
                            null
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun Notices(
    notices: List<Notice>,
    category: NoticeCategory?,
    now: Instant,
    onSelect: (NoticeCategory?) -> Unit,
    onMarkRead: (String) -> Unit,
    onOpenProject: (String) -> Unit,
    stale: (@Composable () -> Unit)?,
) {
    val inbox = inboxOf(notices, category)
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(SegmentGap),
    ) {
        item(key = "filter") { CategoryFilter(inbox.filters, category, onSelect) }
        if (stale != null) item(key = "stale") { Row(Modifier.padding(horizontal = 16.dp)) { stale() } }
        inbox.groups.forEach { group ->
            item(key = "group ${group.projectId}") { GroupHeader(group, Modifier.animateItem()) }
            itemsIndexed(group.notices, key = { _, notice -> notice.id }) { index, notice ->
                NoticeRow(
                    notice = notice,
                    index = index,
                    count = group.notices.size,
                    now = now,
                    onMarkRead = { onMarkRead(notice.id) },
                    onOpen = {
                        onMarkRead(notice.id)
                        notice.projectId?.let(onOpenProject)
                    },
                    modifier = Modifier.animateItem(),
                )
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
private val SegmentGap = ListItemDefaults.SegmentedGap

/** Every category that has notifications, and how many of them are unread. */
@Composable
private fun CategoryFilter(filters: List<NoticeFilter>, selected: NoticeCategory?, onSelect: (NoticeCategory?) -> Unit) {
    val locale = currentLocale()
    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        item { Chip(stringResource(StringsR.string.inbox_all), selected == null, "inbox.filter.all") { onSelect(null) } }
        items(filters) { filter ->
            val title = stringResource(filter.category.title)
            Chip(
                text = if (filter.unread == 0) {
                    title
                } else {
                    stringResource(StringsR.string.inbox_filter, title, numberText(filter.unread.toLong(), locale))
                },
                selected = selected == filter.category,
                tag = "inbox.filter.${filter.category.name.lowercase()}",
            ) { onSelect(filter.category) }
        }
    }
}

@Composable
private fun Chip(text: String, selected: Boolean, tag: String, onClick: () -> Unit) {
    val tokens = LocalColorTokens.current
    FilterChip(
        selected = selected,
        onClick = onClick,
        label = { Text(text) },
        shape = CircleShape,
        colors = FilterChipDefaults.filterChipColors(
            containerColor = tokens.card,
            labelColor = tokens.textPrimary,
            selectedContainerColor = tokens.brand,
            selectedLabelColor = tokens.onBrand,
        ),
        border = FilterChipDefaults.filterChipBorder(enabled = true, selected = selected, borderColor = tokens.border),
        modifier = Modifier.testTag(tag),
    )
}

@Composable
private fun GroupHeader(group: NoticeGroup, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 20.dp, end = 20.dp, top = 18.dp, bottom = 8.dp)
            .testTag("inbox.group.${group.projectId ?: "account"}")
            .semantics(mergeDescendants = true) { heading() },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SectionTitle(
            if (group.projectId == null) stringResource(StringsR.string.inbox_account) else group.projectName ?: group.projectId!!,
            Modifier.weight(1f),
        )
        if (group.unread > 0) {
            Text(
                text = pluralStringResource(StringsR.plurals.inbox_unread_count, group.unread, group.unread),
                style = MaterialTheme.typography.bodyMedium,
                color = LocalColorTokens.current.textSecondary,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun NoticeRow(
    notice: Notice,
    index: Int,
    count: Int,
    now: Instant,
    onMarkRead: () -> Unit,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tokens = LocalColorTokens.current
    val swipe = rememberSwipeToDismissBoxState()
    val scope = rememberCoroutineScope()
    val description = noticeDescription(notice, now)
    val markRead = stringResource(StringsR.string.inbox_mark_read)
    val shapes = ListItemDefaults.segmentedShapes(index, count)
    SwipeToDismissBox(
        state = swipe,
        enableDismissFromStartToEnd = false,
        gesturesEnabled = notice.isUnread,
        // The row stays: it is read, not gone.
        onDismiss = {
            onMarkRead()
            scope.launch { swipe.snapTo(SwipeToDismissBoxValue.Settled) }
        },
        backgroundContent = {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .background(tokens.brand, shapes.shape)
                    .padding(horizontal = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            ) {
                Text(markRead, style = MaterialTheme.typography.labelLarge, color = tokens.onBrand)
                Icon(painterResource(DesignR.drawable.ic_read), contentDescription = null, tint = tokens.onBrand)
            }
        },
        modifier = modifier.padding(horizontal = 16.dp),
    ) {
        SegmentedListItem(
            onClick = onOpen,
            shapes = shapes,
            colors = cardListColors(),
            verticalAlignment = Alignment.Top,
            leadingContent = { NoticeTile(notice.severity) },
            modifier = Modifier
                .testTag("inbox.notice.${notice.id}")
                .semantics {
                    contentDescription = description
                    if (notice.isUnread) {
                        customActions = listOf(CustomAccessibilityAction(markRead) { onMarkRead(); true })
                    }
                },
        ) { NoticeText(notice, now, Modifier.clearAndSetSemantics {}) }
    }
}
