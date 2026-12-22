package com.coloringbook.ai.ui.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ChildCare
import androidx.compose.material.icons.filled.DeleteForever
import androidx.compose.material.icons.filled.ExitToApp
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.coloringbook.ai.ui.auth.AuthViewModel
import com.coloringbook.ai.ui.kidmode.KidModeViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(
    authViewModel: AuthViewModel,
    kidModeViewModel: KidModeViewModel,
    onNavigateToKidMode: () -> Unit,
) {
    val isKidModeActive by kidModeViewModel.isKidModeActive.collectAsState()
    val hasPin by kidModeViewModel.hasPin.collectAsState()
    val isSecurityStateLoaded by kidModeViewModel.isSecurityStateLoaded.collectAsState()
    val pinSetupError by kidModeViewModel.pinSetupError.collectAsState()
    val isSavingPin by kidModeViewModel.isSavingPin.collectAsState()
    var showSignOutDialog by remember { mutableStateOf(false) }
    var showDeleteDialog by remember { mutableStateOf(false) }
    var showPinSetupDialog by remember { mutableStateOf(false) }
    var enableKidModeAfterPinSetup by remember { mutableStateOf(false) }

    Scaffold(
        topBar = {
            TopAppBar(title = { Text("Settings") })
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp),
        ) {
            // Account section
            Text(
                text = "Account",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            Card(modifier = Modifier.fillMaxWidth()) {
                ListItem(
                    headlineContent = { Text("Profile") },
                    supportingContent = { Text("Manage your account") },
                    leadingContent = {
                        Icon(Icons.Filled.Person, contentDescription = null)
                    },
                )
            }

            Spacer(modifier = Modifier.height(24.dp))

            // Kid Mode section
            Text(
                text = "Parental Controls",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            Card(modifier = Modifier.fillMaxWidth()) {
                ListItem(
                    headlineContent = { Text("Kid Mode") },
                    supportingContent = {
                        Text(
                            if (isSecurityStateLoaded) {
                                "Lock app to coloring-only experience"
                            } else {
                                "Loading parental controls..."
                            }
                        )
                    },
                    leadingContent = {
                        Icon(Icons.Filled.ChildCare, contentDescription = null)
                    },
                    trailingContent = {
                        Switch(
                            checked = isKidModeActive,
                            enabled = isSecurityStateLoaded,
                            onCheckedChange = { enabled ->
                                if (enabled) {
                                    if (hasPin) {
                                        kidModeViewModel.enableKidMode(onNavigateToKidMode)
                                    } else {
                                        enableKidModeAfterPinSetup = true
                                        showPinSetupDialog = true
                                    }
                                } else {
                                    kidModeViewModel.requestUnlock()
                                }
                            },
                        )
                    },
                )
                TextButton(
                    enabled = isSecurityStateLoaded,
                    onClick = {
                        kidModeViewModel.clearPinSetupError()
                        enableKidModeAfterPinSetup = false
                        showPinSetupDialog = true
                    },
                    modifier = Modifier.padding(start = 16.dp, bottom = 8.dp),
                ) {
                    Text(if (hasPin) "Change parent PIN" else "Set up parent PIN")
                }
            }

            Spacer(modifier = Modifier.height(24.dp))

            // About section
            Text(
                text = "About",
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.padding(bottom = 8.dp),
            )
            Card(modifier = Modifier.fillMaxWidth()) {
                ListItem(
                    headlineContent = { Text("Version") },
                    supportingContent = { Text("1.0.0") },
                    leadingContent = {
                        Icon(Icons.Filled.Info, contentDescription = null)
                    },
                )
            }

            Spacer(modifier = Modifier.weight(1f))

            // Danger zone
            Card(modifier = Modifier.fillMaxWidth()) {
                ListItem(
                    headlineContent = {
                        TextButton(onClick = { showSignOutDialog = true }) {
                            Icon(Icons.Filled.ExitToApp, contentDescription = null)
                            Text("  Sign Out", color = MaterialTheme.colorScheme.onSurface)
                        }
                    },
                )
                HorizontalDivider()
                ListItem(
                    headlineContent = {
                        TextButton(onClick = { showDeleteDialog = true }) {
                            Icon(Icons.Filled.DeleteForever, contentDescription = null,
                                tint = MaterialTheme.colorScheme.error)
                            Text("  Delete Account", color = MaterialTheme.colorScheme.error)
                        }
                    },
                )
            }
        }
    }

    if (showPinSetupDialog) {
        PinSetupDialog(
            error = pinSetupError,
            isSaving = isSavingPin,
            enablesKidMode = enableKidModeAfterPinSetup,
            onDismiss = {
                if (!isSavingPin) {
                    showPinSetupDialog = false
                    kidModeViewModel.clearPinSetupError()
                }
            },
            onPinChanged = { kidModeViewModel.clearPinSetupError() },
            onSetup = { pin, confirmation ->
                kidModeViewModel.setPin(
                    pin,
                    confirmation,
                    enableKidModeAfterPinSetup,
                ) {
                    showPinSetupDialog = false
                    if (enableKidModeAfterPinSetup) onNavigateToKidMode()
                }
            },
        )
    }

    if (showSignOutDialog) {
        AlertDialog(
            onDismissRequest = { showSignOutDialog = false },
            title = { Text("Sign Out") },
            text = { Text("Are you sure you want to sign out?") },
            confirmButton = {
                TextButton(onClick = {
                    authViewModel.signOut()
                    showSignOutDialog = false
                }) { Text("Sign Out") }
            },
            dismissButton = {
                TextButton(onClick = { showSignOutDialog = false }) { Text("Cancel") }
            },
        )
    }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            title = { Text("Delete Account") },
            text = { Text("This will permanently delete your account and all data. This cannot be undone.") },
            confirmButton = {
                TextButton(onClick = { showDeleteDialog = false }) {
                    Text("Delete", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun PinSetupDialog(
    error: String?,
    isSaving: Boolean,
    enablesKidMode: Boolean,
    onDismiss: () -> Unit,
    onPinChanged: () -> Unit,
    onSetup: (String, String) -> Unit,
) {
    var pin by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (enablesKidMode) "Set Up Parent PIN" else "Change Parent PIN") },
        text = {
            Column {
                Text(
                    if (enablesKidMode) {
                        "Choose a new 4 to 12 digit PIN. Previously saved PINs must be set up again."
                    } else {
                        "Choose a new 4 to 12 digit PIN and confirm it."
                    }
                )
                Spacer(modifier = Modifier.height(12.dp))
                OutlinedTextField(
                    value = pin,
                    onValueChange = {
                        if (it.length <= 12 && it.all { digit -> digit in '0'..'9' }) pin = it
                        onPinChanged()
                    },
                    label = { Text("New PIN") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                )
                OutlinedTextField(
                    value = confirmation,
                    onValueChange = {
                        if (it.length <= 12 && it.all { digit -> digit in '0'..'9' }) confirmation = it
                        onPinChanged()
                    },
                    label = { Text("Confirm PIN") },
                    visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                    singleLine = true,
                    isError = error != null,
                    supportingText = error?.let { message -> { Text(message) } },
                )
            }
        },
        confirmButton = {
            TextButton(
                enabled = !isSaving,
                onClick = { onSetup(pin, confirmation) },
            ) {
                Text(
                    when {
                        isSaving -> "Saving..."
                        enablesKidMode -> "Save and Enable"
                        else -> "Save PIN"
                    }
                )
            }
        },
        dismissButton = {
            TextButton(enabled = !isSaving, onClick = onDismiss) {
                Text("Cancel")
            }
        },
    )
}
