package com.coloringbook.ai.ui.kidmode

import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
abstract class KidModeSecurityModule {
    @Binds
    @Singleton
    abstract fun bindKidModeSecurityStore(
        store: AndroidKidModeSecurityStore,
    ): KidModeSecurityStore
}
