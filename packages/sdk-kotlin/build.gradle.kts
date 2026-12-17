import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("multiplatform") version "2.5.0"
    kotlin("plugin.serialization") version "2.5.0"
    `maven-publish`
    signing
}

group = "com.basefyio"
version = "0.1.0"

val ktorVersion = "3.6.3"
val serializationVersion = "1.13.0"
val coroutinesVersion = "1.11.0"

kotlin {
    explicitApi()

    // The library code lives in commonMain and uses only multiplatform APIs (Ktor client, kotlinx.serialization,
    // kotlinx.coroutines), so further targets can be added without touching it. JVM bytecode 1.8 keeps it usable
    // from Android (any supported API level) and from every JVM still in use.
    jvm {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_1_8) }
        testRuns["test"].executionTask.configure { useJUnitPlatform() }
    }

    sourceSets {
        commonMain.dependencies {
            api("io.ktor:ktor-client-core:$ktorVersion")
            api("org.jetbrains.kotlinx:kotlinx-serialization-json:$serializationVersion")
            api("org.jetbrains.kotlinx:kotlinx-coroutines-core:$coroutinesVersion")
        }
        jvmMain.dependencies {
            // The default engine on the JVM and on Android. Pass your own HttpClient to use another one.
            implementation("io.ktor:ktor-client-okhttp:$ktorVersion")
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation("io.ktor:ktor-client-mock:$ktorVersion")
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Publishing (Maven Central). Nothing here runs unless a publish task is called, and nothing leaves this machine
// without credentials in the environment:
//
//   ./gradlew publishAllPublicationsToStagingRepository      -> build/staging-deploy (a local Maven layout)
//   ./gradlew publishAllPublicationsToCentralRepository      -> needs CENTRAL_USERNAME and CENTRAL_PASSWORD
//
// Artifacts are signed when SIGNING_KEY (an ASCII-armoured private key) and SIGNING_PASSWORD are set; Maven Central
// refuses unsigned artifacts. The release steps are in README.md, "Maintainers: publishing".
// ---------------------------------------------------------------------------------------------------------------

// Maven Central wants a javadoc jar beside every artifact; Kotlin has no javadoc, so it is empty.
val javadocJar by tasks.registering(Jar::class) {
    archiveClassifier.set("javadoc")
}

publishing {
    publications.withType<MavenPublication>().configureEach {
        artifact(javadocJar)
        pom {
            name.set("basefyio for Kotlin")
            description.set("Client for a basefyio project: table queries, end-user sign-in, file storage and Functions.")
            url.set("https://github.com/talyaglobal/basefyio/tree/main/packages/sdk-kotlin")
            licenses {
                license {
                    name.set("MIT License")
                    url.set("https://opensource.org/licenses/MIT")
                }
            }
            developers {
                developer {
                    id.set("basefyio")
                    name.set("basefyio")
                    url.set("https://basefyio.com")
                }
            }
            scm {
                url.set("https://github.com/talyaglobal/basefyio")
                connection.set("scm:git:https://github.com/talyaglobal/basefyio.git")
                developerConnection.set("scm:git:ssh://git@github.com/talyaglobal/basefyio.git")
            }
        }
    }
    repositories {
        maven {
            name = "staging"
            url = uri(layout.buildDirectory.dir("staging-deploy"))
        }
        val centralUser = System.getenv("CENTRAL_USERNAME")
        val centralPassword = System.getenv("CENTRAL_PASSWORD")
        if (!centralUser.isNullOrBlank() && !centralPassword.isNullOrBlank()) {
            maven {
                name = "central"
                url = uri(
                    System.getenv("CENTRAL_REPOSITORY_URL")
                        ?: "https://ossrh-staging-api.central.sonatype.com/service/local/staging/deploy/maven2/",
                )
                credentials {
                    username = centralUser
                    password = centralPassword
                }
            }
        }
    }
}

val signingKey: String? = System.getenv("SIGNING_KEY")
val signingPassword: String? = System.getenv("SIGNING_PASSWORD")

signing {
    isRequired = !signingKey.isNullOrBlank()
    if (!signingKey.isNullOrBlank()) {
        useInMemoryPgpKeys(signingKey, signingPassword ?: "")
        sign(publishing.publications)
    }
}

// Gradle checks that every signing task runs before any publish task that reads its output.
tasks.withType<AbstractPublishToMaven>().configureEach {
    dependsOn(tasks.withType<Sign>())
}
