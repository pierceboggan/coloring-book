package com.coloringbook.ai.ui.navigation

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.coloringbook.ai.ui.albums.AlbumsScreen
import com.coloringbook.ai.ui.auth.AuthScreen
import com.coloringbook.ai.ui.auth.AuthState
import com.coloringbook.ai.ui.auth.AuthViewModel
import com.coloringbook.ai.ui.auth.WelcomeScreen
import com.coloringbook.ai.ui.canvas.ColoringCanvasScreen
import com.coloringbook.ai.ui.dashboard.DashboardScreen
import com.coloringbook.ai.ui.kidmode.KidModeAccessPolicy
import com.coloringbook.ai.ui.kidmode.KidModeScreen
import com.coloringbook.ai.ui.kidmode.KidModeViewModel
import com.coloringbook.ai.ui.settings.SettingsScreen
import com.coloringbook.ai.ui.upload.ImageUploadScreen

@Composable
fun AppNavHost(
    authState: AuthState,
    authViewModel: AuthViewModel,
) {
    val navController = rememberNavController()
    val kidModeViewModel: KidModeViewModel = hiltViewModel()
    val isKidModeActive by kidModeViewModel.isKidModeActive.collectAsState()
    val isKidModeStateLoaded by kidModeViewModel.isKidModeStateLoaded.collectAsState()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route
    val isKidModeCanvas = currentRoute == Screen.Canvas.route &&
        backStackEntry?.arguments?.getBoolean("fromKidMode") == true

    val initialDestination = remember(isKidModeStateLoaded) {
        KidModeAccessPolicy.resolveRootDestination(
            authState = authState,
            isKidModeStateLoaded = isKidModeStateLoaded,
            isKidModeActive = isKidModeActive,
        )
    }

    LaunchedEffect(isKidModeStateLoaded, isKidModeActive, authState, currentRoute) {
        if (!isKidModeStateLoaded) return@LaunchedEffect

        val destination = when {
            isKidModeActive &&
                currentRoute != null &&
                !KidModeAccessPolicy.isRouteAllowedWhileLocked(currentRoute, isKidModeCanvas) ->
                Screen.KidMode.route
            !isKidModeActive && currentRoute == Screen.KidMode.route -> when (authState) {
                is AuthState.Loading -> null
                is AuthState.Unauthenticated -> Screen.Welcome.route
                is AuthState.Authenticated -> Screen.Main.route
            }
            else -> null
        }

        if (destination != null && destination != currentRoute) {
            navController.navigate(destination) {
                popUpTo(0) { inclusive = true }
                launchSingleTop = true
            }
        }
    }

    when {
        initialDestination == null -> {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        }
        isKidModeActive &&
            currentRoute != null &&
            !KidModeAccessPolicy.isRouteAllowedWhileLocked(currentRoute, isKidModeCanvas) -> {
            KidModeScreen(
                viewModel = kidModeViewModel,
                onColorPage = { imageId ->
                    navController.navigate(Screen.Canvas.createRoute(imageId, fromKidMode = true))
                },
            )
        }
        else -> {
            NavHost(
                navController = navController,
                startDestination = initialDestination,
            ) {
                composable(Screen.Welcome.route) {
                    WelcomeScreen(
                        onNavigateToAuth = {
                            navController.navigate(Screen.Auth.route)
                        },
                    )
                }

                composable(Screen.Auth.route) {
                    AuthScreen(
                        authViewModel = authViewModel,
                        onAuthSuccess = {
                            navController.navigate(Screen.Main.route) {
                                popUpTo(0) { inclusive = true }
                            }
                        },
                    )
                }

                composable(Screen.Main.route) {
                    MainScreen(
                        authViewModel = authViewModel,
                        kidModeViewModel = kidModeViewModel,
                        navController = navController,
                    )
                }

                composable(
                    route = Screen.Canvas.route,
                    arguments = listOf(
                        navArgument("imageId") { type = NavType.StringType },
                        navArgument("fromKidMode") {
                            type = NavType.BoolType
                            defaultValue = false
                        },
                    ),
                ) {
                    ColoringCanvasScreen(
                        onBack = { navController.popBackStack() },
                    )
                }

                composable(Screen.KidMode.route) {
                    KidModeScreen(
                        viewModel = kidModeViewModel,
                        onColorPage = { imageId ->
                            navController.navigate(Screen.Canvas.createRoute(imageId, fromKidMode = true))
                        },
                    )
                }
            }
        }
    }

    BackHandler(
        enabled = KidModeAccessPolicy.shouldConsumeBack(
            isKidModeStateLoaded = isKidModeStateLoaded,
            isKidModeActive = isKidModeActive,
        ),
    ) {}
}

@Composable
private fun MainScreen(
    authViewModel: AuthViewModel,
    kidModeViewModel: KidModeViewModel,
    navController: androidx.navigation.NavHostController,
) {
    val innerNavController = rememberNavController()
    val navBackStackEntry by innerNavController.currentBackStackEntryAsState()
    val currentDestination = navBackStackEntry?.destination

    Scaffold(
        bottomBar = {
            NavigationBar {
                bottomNavItems.forEach { item ->
                    val selected = currentDestination?.hierarchy?.any {
                        it.route == item.screen.route
                    } == true

                    NavigationBarItem(
                        icon = {
                            Icon(
                                imageVector = if (selected) item.selectedIcon else item.unselectedIcon,
                                contentDescription = item.label,
                            )
                        },
                        label = { Text(item.label) },
                        selected = selected,
                        onClick = {
                            innerNavController.navigate(item.screen.route) {
                                popUpTo(innerNavController.graph.findStartDestination().id) {
                                    saveState = true
                                }
                                launchSingleTop = true
                                restoreState = true
                            }
                        },
                    )
                }
            }
        },
    ) { padding ->
        NavHost(
            navController = innerNavController,
            startDestination = Screen.Dashboard.route,
            modifier = Modifier.padding(padding),
        ) {
            composable(Screen.Dashboard.route) {
                DashboardScreen(
                    onImageClick = { imageId ->
                        navController.navigate(Screen.Canvas.createRoute(imageId))
                    },
                    onColorClick = { imageId ->
                        navController.navigate(Screen.Canvas.createRoute(imageId))
                    },
                )
            }

            composable(Screen.Upload.route) {
                ImageUploadScreen()
            }

            composable(Screen.Albums.route) {
                AlbumsScreen()
            }

            composable(Screen.Settings.route) {
                SettingsScreen(
                    authViewModel = authViewModel,
                    kidModeViewModel = kidModeViewModel,
                    onNavigateToKidMode = {
                        navController.navigate(Screen.KidMode.route)
                    },
                )
            }
        }
    }
}
