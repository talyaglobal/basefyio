import AuthenticationServices
import BasefyioKit
import BasefyioUI
import SwiftUI

/// The only screen without a session.
struct SignInView: View {
    let model: SessionModel
    /// Replaces the system browser sheet in UI tests.
    let testBrowser: SessionModel.Browser?

    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    var body: some View {
        GeometryReader { geometry in
            // The brand gives way to the text: large type and a phone on its side need the room.
            let share = dynamicTypeSize.isAccessibilitySize || verticalSizeClass == .compact ? 0.3 : 0.5
            ScrollView {
                VStack(spacing: 0) {
                    BrandStage()
                        .frame(height: max(220, (geometry.size.height + geometry.safeAreaInsets.top) * share))
                        // The same surface when the content is pulled down.
                        .background { Theme.stage.padding(.top, -1000) }
                    VStack(alignment: .leading, spacing: 28) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(Strings.signInTitle)
                                .font(Theme.display(30, relativeTo: .largeTitle))
                                .foregroundStyle(Theme.textPrimary)
                                .accessibilityAddTraits(.isHeader)
                                .accessibilityIdentifier("signIn.title")
                            Text(Strings.signInMessage)
                                .foregroundStyle(Theme.textSecondary)
                        }
                        actions
                    }
                    .frame(maxWidth: 440, alignment: .leading)
                    .padding(28)
                    .frame(maxWidth: .infinity)
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .ignoresSafeArea(edges: .top)
        }
        .background(Theme.background)
    }

    @ViewBuilder private var actions: some View {
        switch model.signIn {
        case .idle:
            startButtons
        case .waitingForBrowser:
            progress(Strings.signInWaiting)
        case .exchanging:
            progress(Strings.signInExchanging)
        case .denied:
            notice(Strings.signInDenied, tone: .neutral, id: "signIn.denied")
            startButtons
        case .failed(let failure):
            notice(failure.message, tone: .danger, id: "signIn.failed")
            PrimaryButton(title: Strings.commonRetry, action: start)
                .accessibilityIdentifier("signIn.retry")
        }
    }

    private var startButtons: some View {
        VStack(spacing: 12) {
            PrimaryButton(title: Strings.signInSignIn, action: start)
                .accessibilityIdentifier("signIn.signIn")
            Button(action: start) {
                Text(Strings.signInCreateAccount).fontWeight(.semibold).foregroundStyle(Theme.brandText).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .accessibilityIdentifier("signIn.createAccount")
        }
    }

    private func progress(_ text: LocalizedStringResource) -> some View {
        ProgressView { Text(text) }
            .foregroundStyle(Theme.textSecondary)
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("signIn.progress")
    }

    private func notice(_ text: LocalizedStringResource, tone: StatusTone, id: String) -> some View {
        StatusLabel(text, tone: tone)
            .foregroundStyle(Theme.textPrimary)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(id)
    }

    private func start() {
        Task {
            await model.signIn { page, callback in
                if let testBrowser { return try await testBrowser(page, callback) }
                return try await webAuthenticationSession.signInPage(page, callback: callback)
            }
        }
    }
}

/// The main action of a screen, in the brand colour.
struct PrimaryButton: View {
    let title: LocalizedStringResource
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .fontWeight(.semibold)
                .foregroundStyle(Theme.onBrand)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
    }
}
