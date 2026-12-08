import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { setUpInstall } from './app/core/install';

setUpInstall();

bootstrapApplication(App, appConfig)
  .catch((err) => console.error(err));
