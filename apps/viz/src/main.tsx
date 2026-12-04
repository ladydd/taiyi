import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { IncidentConsole } from './apps/IncidentConsole';
import { MigrateApp } from './apps/migrate/MigrateApp';
import './styles.css';
import './apps/apps.css';
import './apps/migrate/migrate.css';

// ?app=migrate | ?app=incident opens an application console; anything else is the skeleton's replay
const app = new URLSearchParams(location.search).get('app');
const Root = app === 'migrate' ? MigrateApp : app === 'incident' ? IncidentConsole : App;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
