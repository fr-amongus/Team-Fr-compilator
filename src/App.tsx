import React, { useCallback, useEffect, useState } from 'react';
import type { InstalledAppMetadata, StorageEnvironmentInfo } from './types/app';
import {
  deleteInstalledApp,
  getStorageEnvironmentInfo,
  listInstalledApps,
} from './services/storage/appStorage';
import { HomeView } from './components/HomeView';
import { InstallModal } from './components/InstallModal';
import { SplashScreen } from './components/SplashScreen';
import { AppRunner } from './components/AppRunner';
import { MetadataModal } from './components/MetadataModal';
import { ExportNativeModal } from './components/ExportNativeModal';
import { AppSettingsModal } from './components/AppSettingsModal';

type ViewState =
  | { screen: 'home' }
  | { screen: 'splash'; app: InstalledAppMetadata }
  | { screen: 'running'; app: InstalledAppMetadata };

type ModalState =
  | { open: false }
  | { open: true; mode: 'create' }
  | { open: true; mode: 'update-files'; app: InstalledAppMetadata };

export const App: React.FC = () => {
  const [apps, setApps] = useState<InstalledAppMetadata[]>([]);
  const [envInfo, setEnvInfo] = useState<StorageEnvironmentInfo | null>(null);
  const [view, setView] = useState<ViewState>({ screen: 'home' });
  const [modal, setModal] = useState<ModalState>({ open: false });
  const [inspectingApp, setInspectingApp] = useState<InstalledAppMetadata | null>(null);
  const [exportApp, setExportApp] = useState<InstalledAppMetadata | null>(null);
  const [settingsApp, setSettingsApp] = useState<InstalledAppMetadata | null>(null);

  const refreshData = useCallback(async () => {
    const [list, info] = await Promise.all([
      listInstalledApps(),
      getStorageEnvironmentInfo(),
    ]);
    setApps(list);
    setEnvInfo(info);
  }, []);

  useEffect(() => {
    refreshData();
  }, [refreshData]);

  const handleLaunchApp = (app: InstalledAppMetadata) => {
    setView({ screen: 'splash', app });
  };

  const handleSplashReady = useCallback(() => {
    setView((prev) => {
      if (prev.screen !== 'splash') return prev;
      return { screen: 'running', app: prev.app };
    });
  }, []);

  const handleDeleteApp = async (app: InstalledAppMetadata) => {
    await deleteInstalledApp(app.id);
    await refreshData();
  };

  const handleModalSuccess = async (savedApp: InstalledAppMetadata) => {
    setModal({ open: false });
    await refreshData();
    setView((prev) => {
      if (
        (prev.screen === 'running' || prev.screen === 'splash') &&
        prev.app.id === savedApp.id
      ) {
        return { screen: 'splash', app: savedApp };
      }
      return prev;
    });
  };

  const handleSettingsSaved = async (updatedApp: InstalledAppMetadata) => {
    setSettingsApp(null);
    await refreshData();
    setView((prev) => {
      if (prev.screen === 'running' && prev.app.id === updatedApp.id) {
        return { screen: 'running', app: updatedApp };
      }
      return prev;
    });
  };

  return (
    <>
      <HomeView
        apps={apps}
        envInfo={envInfo}
        onNewApp={() => setModal({ open: true, mode: 'create' })}
        onLaunchApp={handleLaunchApp}
        onChangeFiles={(app) => setModal({ open: true, mode: 'update-files', app })}
        onDeleteApp={handleDeleteApp}
        onInspectJson={(app) => setInspectingApp(app)}
        onExportNative={(app) => setExportApp(app)}
        onOpenSettings={(app) => setSettingsApp(app)}
      />

      {view.screen === 'splash' && (
        <SplashScreen
          app={view.app}
          onReady={handleSplashReady}
          onCancel={() => setView({ screen: 'home' })}
          onRepairFiles={(app) => {
            setView({ screen: 'home' });
            setModal({ open: true, mode: 'update-files', app });
          }}
        />
      )}

      {view.screen === 'running' && (
        <AppRunner
          app={view.app}
          onExit={() => setView({ screen: 'home' })}
          onChangeFiles={(app) => setModal({ open: true, mode: 'update-files', app })}
          onExportNative={(app) => setExportApp(app)}
          onOpenSettings={(app) => setSettingsApp(app)}
        />
      )}

      {modal.open && (
        <InstallModal
          mode={modal.mode}
          existingApp={modal.mode === 'update-files' ? modal.app : undefined}
          onClose={() => setModal({ open: false })}
          onSuccess={handleModalSuccess}
        />
      )}

      {inspectingApp && (
        <MetadataModal
          app={inspectingApp}
          onClose={() => setInspectingApp(null)}
        />
      )}

      {exportApp && (
        <ExportNativeModal
          app={exportApp}
          onClose={() => setExportApp(null)}
        />
      )}

      {settingsApp && (
        <AppSettingsModal
          app={settingsApp}
          onClose={() => setSettingsApp(null)}
          onSaved={handleSettingsSaved}
        />
      )}
    </>
  );
};

export default App;
