# UE scene workflow

Open the Scene workflow on the build card of a third-person UE project. The source is the saved scene board. The five supported stages are asset preparation, Blender conversion, UE placement, level verification and a short headless play test.

Click or drag a missing stage from the library. Select a link or node and press Delete to remove it. Only adjacent stages can connect. Save a connected prefix as a local template to reuse its layout and stopping point in another UE project. Templates do not contain project assets or scene data.

Step executes the next stage. Resume reuses the latest compatible checkpoint. Starting fresh creates a new batch and keeps existing actors. Close the UE project before confirming. After an interrupted import inspect the map or use Undo before starting another batch. Undo restores the level and retains imported assets.

POST /projects/:id/unreal/forest still accepts a scene plan. Optional end selects sources, blender, import, verify or play (default). Optional resume references the latest eligible batch. Each continuation has its own workflow history. A successful partial run reports the number of completed stages. Checkpoints in project storage require matching inputs, files and, after placement, the saved level snapshot. Earlier runs without checkpoints remain viewable.
