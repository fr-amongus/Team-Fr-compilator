import React, { useCallback, useEffect, useState } from 'react';
import type {
  InstalledAppMetadata,
  LoadedInputBundle,
  StorageEnvironmentInfo,
} from './types/app';
import {
  deleteInstalledApp,
  getStorageEnvironmentInfo,
  listInstalledApps,
} from './services/storage/appStorage';
import {
  exportBackupArchive,
  importBackupArchive,
} from './services/storage/backupService';
import { HomeView } from './components/HomeView';
import { InstallModal } from './components/InstallModal';
import { SplashScreen } from './components/SplashScreen';
import { AppRunner } from './components/AppRunner';
import { MetadataModal } from './components/MetadataModal';
import { ExportNativeModal } from './components/ExportNativeModal';
import { AppSettingsModal } from './components/AppSettingsModal';
import { ChangelogModal } from './components/ChangelogModal';
import { StartupUpdater } from './components/StartupUpdater';

declare const __APP_VERSION__: string;

type ViewState =
  | { screen: 'home' }
  | { screen: 'splash'; app: InstalledAppMetadata }
  | { screen: 'running'; app: InstalledAppMetadata };

type ModalState =
  | { open: false }
  | { open: true; mode: 'create'; initialBundle?: LoadedInputBundle | null }
  | { open: true; mode: 'update-files'; app: InstalledAppMetadata };

export const App: React.FC = () => {
  const [startupReady, setStartupReady] = useState(false);
  const [effectiveVersion, setEffectiveVersion] = useState(
    typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.2.1'
  );
  const [apps, setApps] = useState<InstalledAppMetadata[]>([]);
  const [envInfo, setEnvInfo] = useState<StorageEnvironmentInfo | null>(null);
  const [view, setView] = useState<ViewState>({ screen: 'home' });
  const [modal, setModal] = useState<ModalState>({ open: false });
  const [inspectingApp, setInspectingApp] = useState<InstalledAppMetadata | null>(null);
  const [exportApp, setExportApp] = useState<InstalledAppMetadata | null>(null);
  const [settingsApp, setSettingsApp] = useState<InstalledAppMetadata | null>(null);
  const [showChangelog, setShowChangelog] = useState(false);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null
  );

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

  const handleExportBackup = async (singleApp?: InstalledAppMetadata) => {
    try {
      const res = await exportBackupArchive(singleApp ? [singleApp] : undefined);
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      setBanner({
        tone: 'success',
        text: `Sauvegarde exportée : ${res.fileName} (${res.appCount} application${res.appCount > 1 ? 's' : ''}).`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Échec de l’export de sauvegarde.',
      });
    }
  };

  const handleImportBackupFile = async (file: File) => {
    try {
      const res = await importBackupArchive(file, 'overwrite');
      await refreshData();
      const total = res.importedCount + res.updatedCount;
      setBanner({
        tone: 'success',
        text:
          total > 0
            ? `Sauvegarde restaurée : ${res.importedCount} ajoutée(s), ${res.updatedCount} mise(s) à jour (${res.appNames.join(', ')}).`
            : 'Aucune application trouvée dans cette sauvegarde.',
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Impossible de restaurer cette sauvegarde.',
      });
    }
  };

  if (!startupReady) {
    return (
      <StartupUpdater
        onReady={(resolvedVersion) => {
          if (resolvedVersion) setEffectiveVersion(resolvedVersion);
          setStartupReady(true);
        }}
      />
    );
  }

  return (
    <>
      <HomeView
        apps={apps}
        envInfo={envInfo}
        appVersion={effectiveVersion}
        bannerMessage={banner}
        onDismissBanner={() => setBanner(null)}
        onNewApp={() => setModal({ open: true, mode: 'create' })}
        onLaunchApp={handleLaunchApp}
        onChangeFiles={(app) => setModal({ open: true, mode: 'update-files', app })}
        onDeleteApp={handleDeleteApp}
        onInspectJson={(app) => setInspectingApp(app)}
        onExportNative={(app) => setExportApp(app)}
        onOpenSettings={(app) => setSettingsApp(app)}
        onDropBundle={(bundle) =>
          setModal({ open: true, mode: 'create', initialBundle: bundle })
        }
        onExportBackup={handleExportBackup}
        onImportBackupFile={handleImportBackupFile}
        onOpenChangelog={() => setShowChangelog(true)}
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
          initialBundle={modal.mode === 'create' ? modal.initialBundle : undefined}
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

      {showChangelog && (
        <ChangelogModal
          currentVersion={effectiveVersion}
          onClose={() => setShowChangelog(false)}
        />
      )}
    </>
  );
};

export default App;
