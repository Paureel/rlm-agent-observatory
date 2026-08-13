# Tutorial: save and restore a project

Project snapshots preserve the entire coherent Recursopus state: run projection, topology, execution history, activity, transcript, durable knowledge, selection, filters, and investigation cursor.

## Save

1. Attach a live run and wait for the desired checkpoint.
2. Choose `SAVE / LOAD` from either the Overview or Knowledge screen.
3. Give the checkpoint a descriptive project name.
4. Select `SAVE CURRENT`.

The saved record contains run plus knowledge. Saving does not pause or mutate the agent. It is written to IndexedDB in the current browser profile; it is not uploaded to the dashboard server.

## Load

1. Open `SAVE / LOAD`.
2. Choose `LOAD PROJECT` next to a saved record.
3. The app switches atomically to immutable saved replay. Both `OV` and `KN` now use that restored project.

Historical selection and the replay cursor remain linked across the restored panes. A saved replay does not claim to be a live daemon connection.

## Return to live

Choose `UNLOAD PROJECT · RETURN LIVE` when a telemetry URL is still configured, or `UNLOAD PROJECT` when it is not. The restored run and its knowledge unload together; the app never mixes saved knowledge with another live run.

## Portable backup

Choose `EXPORT` beside a saved project to download a `.recursopus.json` file. On another compatible installation, open `SAVE / LOAD` and choose `IMPORT PROJECT`. The same schema and size checks run before the imported project is stored. Legacy `.rlmobservatory.json` backups remain importable.

Browser storage can be cleared by profile cleanup, private-browsing expiry, or operator action, so export important checkpoints. A project can contain prompts and credential-filtered tool payloads; handle the browser profile and exported files as sensitive data.
