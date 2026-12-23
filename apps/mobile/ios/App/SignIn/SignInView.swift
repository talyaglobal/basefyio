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

    var body: some View {
        ScrollView {
            VStack(spacing: 32) {
                VStack(spacing: 12) {
                    Text(Strings.signInTitle)
                        .font(.largeTitle.bold())
                        .foregroundStyle(Theme.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("signIn.title")
                    Text(Strings.signInMessage)
                        .foregroundStyle(Theme.textSecondary)
                }
                .multilineTextAlignment(.center)
                actions
            }
            .frame(maxWidth: 400)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
        .defaultScrollAnchor(.center)
        .scrollBounceBehavior(.basedOnSize)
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
                Text(Strings.signInCreateAccount).frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .accessibilityIdentifier("signIn.createAccount")
        }
    }

    private func progress(_ text: LocalizedStringResource) -> some View {
        ProgressView { Text(text) }
            .foregroundStyle(Theme.textSecondary)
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
                .foregroundStyle(Theme.onBrand)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
    }
}
