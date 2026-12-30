import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hive/hive.dart';
import 'package:intl/intl.dart';
import 'package:timekeeper/models/project.dart';
import 'package:timekeeper/models/task.dart';
import 'package:timekeeper/models/time_entry.dart';
import 'package:timekeeper/screens/reports_screen.dart';
import 'package:timekeeper/services/database.dart';
import 'package:timekeeper/services/database/database_core.dart';
import 'package:timekeeper/widgets/reports/report_session_row.dart';

import 'test_helpers/hive_test_utils.dart';
import 'test_helpers/widget_db_utils.dart';

final proof = Platform.environment['QA_ARTIFACTS']!;
final db = DatabaseService();
late int project, shift, other, task;
late DateTime midnight;
DateTime at(int minute) => midnight.add(Duration(minutes: minute));

Future<void> seed() async {
  await HiveTestUtils.setUpHiveForTesting();
  await db.init();
  expect(Hive.box('sessions').isEmpty, isTrue);
  // Both reporting days are complete even on a Monday or at midnight.
  final now = DateTime.now();
  midnight = DateTime(now.year, now.month, now.day - 1);
  project = await db.createProject(Project(name: 'Night desk'));
  task = await db.createTask(Task(projectId: project, name: 'Dispatch'));
  Future<int> session(bool target) async {
    final id = await db.startSession(project);
    await db.stopSession(id);
    final span = target ? 60 : 15;
    final assigned = target ? 45 : 15;
    await db.replaceSession(TimeEntry(
      id: id,
      projectId: project,
      start: at(-span),
      end: at(span),
      taskEntries: [
        TaskEntry(
            sessionId: id,
            taskId: task,
            taskName: 'Dispatch',
            start: at(-assigned),
            end: at(assigned))
      ],
      pauses: [if (target) Pause(start: at(-10), end: at(10))],
    ));
    await db.createAndApplyTag(id, target ? 'Night shift' : 'Handover');
    return id;
  }

  shift = await session(true);
  other = await session(false);
  await db.createTag('Reviewed');
}

// Read the four stored boxes independently of the editor and report services.
// Exact minute offsets retain fractional drift. Child record IDs can change.
Map<String, List> rows() {
  num minutes(dynamic stamp) =>
      ((stamp as int) - midnight.millisecondsSinceEpoch) / Duration.millisecondsPerMinute;
  List span(Map row) => [
        for (final k in ['start_ts', 'end_ts']) minutes(row[k])
      ];
  Iterable<Map> box(String name) => Hive.box(name).values.cast<Map>();
  return {
    'sessions': [
      for (final r in box('sessions')) [r['id'], r['project_id'], ...span(r)]
    ],
    'tasks': [
      for (final r in box('task_entries'))
        [r['session_id'], r['task_id'], r['task_name'], ...span(r)]
    ],
    'breaks': [
      for (final r in box('pauses')) [r['session_id'], ...span(r)]
    ],
    'tags': [
      for (final e in Hive.box('session_tags').toMap().entries)
        [e.key, ...(List<String>.from(e.value as List)..sort())]
    ],
  };
}

void verify(Map<String, List> data, {bool split = false, bool reviewed = false}) {
  final ids = Hive.box('sessions').keys.where((id) => id != shift && id != other);
  expect(ids, hasLength(split ? 1 : 0));
  final tail = split ? ids.single as int : shift;
  expect(
      data['sessions'],
      unorderedEquals([
        [other, project, -15, 15],
        [shift, project, -60, split ? 0 : 60],
        if (split) [tail, project, 0, 60],
      ]));
  expect(
      data['tasks'],
      unorderedEquals([
        [other, task, 'Dispatch', -15, 15],
        [shift, task, 'Dispatch', -45, split ? -10 : 45],
        if (split) [tail, task, 'Dispatch', 10, 45],
      ]));
  expect(
      data['breaks'],
      unorderedEquals([
        if (split) [shift, -60, -45],
        [shift, -10, split ? 0 : 10],
        if (split) [tail, 0, 10],
      ]));
  expect(
      data['tags'],
      unorderedEquals([
        [other, 'Handover'],
        [shift, 'Night shift', if (reviewed) 'Reviewed'],
        if (split) [tail, 'Night shift'],
      ]));
}

Future<void> capture(WidgetTester tester, GlobalKey key, String name) async {
  final boundary = key.currentContext!.findRenderObject() as RenderRepaintBoundary;
  await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 1.5);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    await File('$proof/$name.png').writeAsBytes(png!.buffer.asUint8List());
    image.dispose();
  });
}

void main() {
  if (Directory.current.path != '/work' || proof != '/proofs') {
    throw StateError('Run in a disposable Workbench project snapshot.');
  }
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(() async {
    for (final (family, file) in [
      ('Roboto', 'Roboto-Regular.ttf'),
      ('MaterialIcons', 'MaterialIcons-Regular.otf')
    ]) {
      final bytes = await File('/sdk/bin/cache/artifacts/material_fonts/$file').readAsBytes();
      await (FontLoader(family)..addFont(Future.value(ByteData.sublistView(bytes)))).load();
    }
  });
  setUp(seed);
  tearDown(HiveTestUtils.tearDownHive);

  for (final split in [false, true]) {
    final name = split ? 'split' : 'discard';
    testWidgets(
        split
            ? 'Split saves the pending break and both tagged halves at midnight'
            : 'Discard keeps an instant tag and both original overlapping timelines',
        (tester) async {
      closeDatabaseAfterWidgetTest(tester);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(430, 940);
      addTearDown(tester.view.reset);
      final key = GlobalKey();
      Future<void> tap(Finder target, {Finder? until}) async {
        if (target.hitTestable().evaluate().isEmpty) await tester.ensureVisible(target);
        await tester.tap(target);
        if (until == null) {
          await tester.pumpAndSettle();
        } else {
          await finishDatabaseLoad(tester, until: until);
        }
      }

      Finder row(String span) =>
          find.ancestor(of: find.text(span), matching: find.byType(ReportSessionRow));
      Finder inside(Finder parent, String label) =>
          find.descendant(of: parent, matching: find.text(label));
      String total() {
        final header = find.ancestor(of: find.text('Total time'), matching: find.byType(Wrap));
        final labels = find.descendant(of: header, matching: find.byType(Text));
        return tester.widget<Text>(labels.last).data!;
      }

      Future<void> reports() async {
        await tester.pumpWidget(RepaintBoundary(
          key: key,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: ThemeData(
                useMaterial3: true, fontFamily: 'Roboto', colorSchemeSeed: Colors.deepPurple),
            home: const ReportsScreen(),
          ),
        ));
        await finishDatabaseLoad(tester);
        await tap(find.byTooltip('Choose report range'));
        await tap(
            find.ancestor(
                of: find.text('Since last week'),
                matching: find.byWidgetPredicate((w) => w is CheckedPopupMenuItem)),
            until: find.text('Total time'));
      }

      final before = rows();
      verify(before);
      await reports();
      final initial = total();
      expect(initial, '2h 10m');
      final target = row('00:00 – 01:00');
      expect(inside(target, 'Night shift'), findsOneWidget);
      expect(inside(target, '0h 50m'), findsOneWidget);
      expect(inside(row('00:00 – 00:15'), 'Handover'), findsOneWidget);
      await tap(target, until: find.text('Save changes'));
      expect(find.text('23:00'), findsWidgets);
      expect(find.text('01:00'), findsWidgets);
      await tap(find.text('List'));
      await tap(find.byTooltip('Segment actions').first);
      await tap(find.text('Convert to Break'));
      expect(find.text('Unsaved changes'), findsOneWidget);
      expect(find.text('1h 25m work'), findsOneWidget);

      final expectedTotal = split ? '1h 55m' : '2h 10m';
      if (split) {
        Future<void> preview() async {
          await tap(find.byTooltip('More options'));
          await tap(find.text('Split session'));
          expect(find.text('Your unsaved edits will be saved before splitting.'), findsOneWidget);
          expect(find.text(DateFormat('MMM d HH:mm').format(midnight)), findsOneWidget);
        }

        await preview();
        await tap(find.text('Cancel'));
        expect(rows(), equals(before));
        expect(find.text('Unsaved changes'), findsOneWidget);
        await preview();
        await capture(tester, key, name);
        await tap(find.text('Split'), until: find.text('Total time'));
      } else {
        final reviewed = find.widgetWithText(FilterChip, 'Reviewed');
        final done = find.widgetWithText(TextButton, 'Done');
        await tap(find.byTooltip('Edit tags'), until: reviewed);
        await tester.tap(reviewed);
        // Selection is optimistic. Done stays disabled until the Hive write finishes.
        await finishDatabaseLoad(tester,
            completed: () =>
                tester.widget<FilterChip>(reviewed).selected &&
                tester.widget<TextButton>(done).onPressed != null);
        await tester.tap(done);
        // The same label also appears in the tag dialog while it closes.
        await finishDatabaseLoad(tester,
            until: find.text('Reviewed'), completed: () => done.evaluate().isEmpty);
        verify(rows(), reviewed: true);
        await tester.binding.handlePopRoute();
        await tester.pumpAndSettle();
        expect(find.text('Discard changes?'), findsOneWidget);
        await capture(tester, key, name);
        await tap(find.text('Discard'), until: inside(target, 'Reviewed'));
      }
      final returned = total();
      expect(inside(row('00:00 – 00:15'), 'Handover'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      var closed = false;
      final closing = DatabaseCore().close().whenComplete(() => closed = true);
      await finishDatabaseLoad(tester, completed: () => closed);
      await closing;
      await tester.runAsync(db.init);
      final after = rows();
      await reports();
      final reopened = total();
      await capture(tester, key, '$name-report');
      File('$proof/$name.json').writeAsStringSync(const JsonEncoder.withIndent('  ').convert({
        'minutesFrom': midnight.toUtc().toIso8601String(),
        'columns': {
          'sessions': ['session', 'project', 'start', 'end'],
          'tasks': ['session', 'task', 'title', 'start', 'end'],
          'breaks': ['session', 'start', 'end'],
          'tags': ['session', 'tags...'],
        },
        'reportTotals': {'before': initial, 'returned': returned, 'reopened': reopened},
        'before': before,
        'reopened': after,
      }));
      verify(after, split: split, reviewed: !split);
      expect(returned, expectedTotal);
      expect(reopened, expectedTotal);
      expect(inside(target, 'Night shift'), findsOneWidget);
      expect(inside(target, '0h 50m'), findsOneWidget);
      if (!split) expect(inside(target, 'Reviewed'), findsOneWidget);
      final previous = row('23:00 – 00:00');
      await tester.scrollUntilVisible(previous, 180, maxScrolls: 5);
      expect(inside(previous, 'Night shift'), findsOneWidget);
      expect(inside(previous, split ? '0h 35m' : '0h 50m'), findsOneWidget);
    });
  }
}
