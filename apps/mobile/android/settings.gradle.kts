pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "basefyio"
include(
    ":app", ":core:network", ":core:session", ":core:design", ":core:strings", ":core:workspace",
    ":feature:home", ":feature:project", ":feature:inbox",
)
