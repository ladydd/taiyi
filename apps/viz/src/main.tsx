import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { IncidentApp } from './apps/incident/IncidentApp';
import { MigrateApp } from './apps/migrate/MigrateApp';
import './styles.css';
import './apps/apps.css';
import './apps/migrate/migrate.css';
import './apps/incident/incident.css';

// ?app=migrate | ?app=incident opens an application; anything else is the skeleton's replay
const app = new URLSearchParams(location.search).get('app');
const Root = app === 'migrate' ? MigrateApp : app === 'incident' ? IncidentApp : App;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
