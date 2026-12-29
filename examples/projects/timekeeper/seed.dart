// This entry point runs only in the workbench's disposable browser profile.
import 'package:flutter/widgets.dart';
import 'package:timekeeper/main.dart' as app;
import 'package:timekeeper/models/project.dart';
import 'package:timekeeper/models/time_entry.dart';
import 'package:timekeeper/services/database.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final db = DatabaseService();
  await db.init();
  if ((await db.getProjects()).isNotEmpty) {
    throw StateError('The fixture needs an empty browser profile');
  }

  Future<void> record(String name, DateTime start, DateTime end,
      {List<Pause> pauses = const []}) async {
    final project = await db.createProject(Project(name: name));
    final id = await db.startSession(project);
    await db.stopSession(id);
    await db.replaceSession(TimeEntry(
        id: id, projectId: project, start: start, end: end, pauses: pauses));
  }

  // The short sessions on either side catch an export of the wrong week.
  await record(
      'Handover', DateTime(2027, 1, 3, 22, 15), DateTime(2027, 1, 3, 22, 30));
  await record('Night, shift', DateTime(2027, 1, 3, 23, 30),
      DateTime(2027, 1, 4, 1, 45), pauses: [
    Pause(start: DateTime(2027, 1, 4, 0, 15), end: DateTime(2027, 1, 4, 0, 30))
  ]);
  await record(
      'Planning', DateTime(2027, 1, 4, 2, 15), DateTime(2027, 1, 4, 2, 45));
  app.main();
}
