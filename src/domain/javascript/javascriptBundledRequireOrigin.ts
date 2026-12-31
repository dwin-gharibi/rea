import * as t from "@babel/types";
import { ambientPathMayHaveChanged } from "./javascriptSemanticEffectLog.js";

import {
  javascriptBootstrapAt,
  runsAtBootstrapStartup,
  type WebpackLoaderMemberWrites,
  type WebpackStartupLoader,
} from "./javascriptBootstrap.js";
import { javascriptBundlerFactoryRoles } from "./javascriptBundlerFactoryRoles.js";
import { proveJavaScriptBootstrapIntegrity } from "./javascriptBootstrapIntegrity.js";
import {
  semanticMemberChain,
  semanticStaticPropertyKey,
  readExactJavaScriptLiteral,
  unwrapJavaScriptExpression,
} from "./javascriptAstValues.js";
import { collectJavaScriptIdentityWritesSteps } from "./javascriptElectronMemberWrites.js";
import { semanticBindingAtRead } from "./javascriptSemanticMutationInitializers.js";
import { isUnmodifiedGlobalReference } from "./javascriptSemanticGlobalReference.js";
import { createSemanticModuleInterop } from "./javascriptModuleInterop.js";
import {
  semanticReplaceableRequireOrigin,
  semanticRequireOriginCandidate,
} from "./javascriptSemanticRequireOrigin.js";
import type { JavaScriptRequireOrigin } from "./javascriptSemanticRequireOriginSlot.js";
import type { JavaScriptModuleOrigin } from "./javascriptSemanticIr.js";
import {
  identifierBindingId,
  resolveSemanticBindingState,
  semanticResolutionBlocked,
  semanticStableInitializer,
  type JavaScriptSemanticAnalysisState,
} from "./javascriptSemanticState.js";
import {
  argumentValue,
  moduleFactory,
  modulePropertyName,
} from "./javascriptStaticAnalysisHelpers.js";
import {
  completeSemanticSteps,
  traverseJavaScriptValueAst,
} from "./javascriptSemanticTraversal.js";
import { semanticConsumerMemo } from "./javascriptSemanticConsumer.js";

const BOOTSTRAP_RUNTIME = "webpack-bootstrap";

interface BootstrapExternals {
  readonly replacedKeys: ReadonlySet<string>;
  readonly loaderProven: boolean;
  readonly loaderBindingIds: ReadonlySet<string>;
  readonly interopGetterBindingIds: ReadonlySet<string>;
  readonly exportGetterBindingIds: ReadonlySet<string>;
  readonly externals: ReadonlyMap<string, JavaScriptModuleOrigin | null>;
}

const proofs =
  semanticConsumerMemo<WeakMap<t.CallExpression, BootstrapExternals | null>>();

export const semanticBundledRequireOrigin = (
  node: t.Node | null | undefined,
  state: JavaScriptSemanticAnalysisState,
): JavaScriptRequireOrigin | undefined => {
  const result = semanticBundledRequireOriginCandidate(node, state);
  return result?.origin.loaderAuthority === "candidate" ? undefined : result;
};

export const semanticBundledRequireOriginCandidate = (
  node: t.Node | null | undefined,
  state: JavaScriptSemanticAnalysisState,
): JavaScriptRequireOrigin | undefined => {
  const chain = semanticMemberChain(node);
  const current = chain?.root;
  if (
    chain?.members.length === 0 &&
    t.isCallExpression(current) &&
    t.isMemberExpression(current.callee) &&
    semanticStaticPropertyKey(
      current.callee.property,
      current.callee.computed,
    ) === "n" &&
    t.isIdentifier(current.callee.object) &&
    current.arguments.length === 1
  ) {
    const loaderBindingId = resolveSemanticBindingState(
      state,
      current.callee.object,
      current.callee.object.name,
    )?.bindingId;
    const nested = interopArgumentOrigin(
      current.arguments[0],
      loaderBindingId,
      state,
    );
    const proof =
      nested === undefined || loaderBindingId === undefined
        ? undefined
        : bootstrapProofForLoaderCall(current, loaderBindingId, state);
    if (
      nested !== undefined &&
      loaderBindingId !== undefined &&
      proof?.interopGetterBindingIds.has(loaderBindingId) === true
    )
      return proof.loaderProven
        ? nested
        : {
            ...nested,
            origin: { ...nested.origin, loaderAuthority: "candidate" },
          };
  }
  if (
    chain === undefined ||
    !t.isCallExpression(current) ||
    !t.isIdentifier(current.callee) ||
    current.arguments.length !== 1
  )
    return undefined;
  const key = argumentValue(current.arguments[0]);
  if (key === undefined) return undefined;
  const loader = current.callee;
  if (semanticResolutionBlocked(state, loader, loader.name)) return undefined;
  const binding = resolveSemanticBindingState(state, loader, loader.name);
  if (
    binding === undefined ||
    binding.definitions.length !== 1 ||
    binding.definitions[0]?.kind === "assignment"
  )
    return undefined;
  for (
    let ancestor = state.parentsByNode.get(current);
    ancestor !== undefined;
    ancestor = state.parentsByNode.get(ancestor)
  ) {
    if (!t.isCallExpression(ancestor)) continue;
    const proof = bootstrapExternals(ancestor, state);
    if (proof === null || !proof.loaderBindingIds.has(binding.bindingId))
      continue;
    const origin = proof.externals.get(key);
    return origin !== null && origin !== undefined
      ? {
          origin: {
            ...origin,
            importedPath: chain.members,
            resolutionMode: "require",
          },
          call: current,
        }
      : undefined;
  }
  return undefined;
};

const interopArgumentOrigin = (
  argument: t.Node | undefined,
  loaderBindingId: string | undefined,
  state: JavaScriptSemanticAnalysisState,
): JavaScriptRequireOrigin | undefined => {
  let node = argument;
  if (t.isIdentifier(node)) {
    if (semanticResolutionBlocked(state, node, node.name)) return undefined;
    const initializer = semanticStableInitializer(
      resolveSemanticBindingState(state, node, node.name),
      state,
    );
    if (
      initializer === undefined ||
      initializer.projection.length > 0 ||
      (initializer.node.end ?? Infinity) > (node.start ?? -1)
    )
      return undefined;
    node = initializer.node;
  }
  if (!t.isCallExpression(node) || !t.isIdentifier(node.callee))
    return undefined;
  const origin =
    semanticRequireOriginCandidate(node, state) ??
    (identifierBindingId(state, node.callee) === loaderBindingId
      ? semanticBundledRequireOriginCandidate(node, state)
      : undefined);
  return origin?.origin.importedPath.length === 0 ? origin : undefined;
};

export const webpackLoaderMemberWrites = (
  loaderBindingIds: ReadonlySet<string>,
  state: JavaScriptSemanticAnalysisState,
): WebpackLoaderMemberWrites => {
  const writes = new Map(
    ["n", "d", "o", "x", "O"].map((member) => [member, new Set<t.Node>()]),
  );
  const interop = createSemanticModuleInterop(state);
  const excludesLoader = (node: t.Node): boolean =>
    interop.isFreshObject(node) || readExactJavaScriptLiteral(node).found;
  const loaderMayOwnReference = (root: t.Node): boolean => {
    const first = unwrapJavaScriptExpression(root).node;
    if (!t.isIdentifier(first)) return !excludesLoader(first);
    const pending = [first];
    const seen = new Set<t.Identifier>();
    while (pending.length > 0) {
      const node = pending.pop();
      if (node === undefined || seen.has(node)) continue;
      seen.add(node);
      if (seen.size > state.precision.alias_selections) {
        state.observations.valueResourceLimits.add("alias-selections");
        return true;
      }
      const binding = resolveSemanticBindingState(state, node, node.name);
      if (binding === undefined) return true;
      if (loaderBindingIds.has(binding.bindingId)) return true;
      const selected = semanticBindingAtRead(binding, node, state).binding;
      for (const initializers of [
        selected.initializers,
        selected.referenceInitializers,
      ])
        for (const source of initializers) {
          if (source.projection.length !== 0) return true;
          const next = unwrapJavaScriptExpression(source.node).node;
          if (t.isIdentifier(next)) pending.push(next);
          else if (!excludesLoader(next)) return true;
        }
    }
    return false;
  };
  completeSemanticSteps(
    collectJavaScriptIdentityWritesSteps(
      state.program,
      state.erasedSyntaxNodes,
      (root, kind) => {
        return kind === "member" && loaderMayOwnReference(root)
          ? [["loader"]]
          : [];
      },
      interop.intrinsicInvocation,
      interop.staticString,
      interop.isFreshObject,
      (node, path) => {
        for (const [member, selected] of writes)
          if (path.length < 2 || path[1] === member || path[1] === null)
            selected.add(node);
      },
    ),
  );
  return writes;
};

const canonicalWebpackRuntimeHelpers = (
  loaderBindingIds: ReadonlySet<string>,
  bootstrapBody: t.BlockStatement,
  state: JavaScriptSemanticAnalysisState,
): Pick<
  BootstrapExternals,
  "interopGetterBindingIds" | "exportGetterBindingIds"
> => {
  const writes = webpackLoaderMemberWrites(loaderBindingIds, state);
  const installed = (
    helper: string,
    canonical: (write: t.AssignmentExpression) => boolean,
  ): boolean => {
    const [write, ...others] = writes.get(helper) ?? [];
    return (
      others.length === 0 &&
      t.isAssignmentExpression(write) &&
      isInstalledBeforeEntryDispatch(
        write,
        bootstrapBody,
        { bindingIds: loaderBindingIds, selectingWrites: () => writes },
        state,
      ) &&
      canonical(write)
    );
  };
  const proven = (holds: boolean): ReadonlySet<string> =>
    holds ? loaderBindingIds : new Set();
  return {
    interopGetterBindingIds: proven(
      installed("n", (write) =>
        isCanonicalInteropGetter(write, loaderBindingIds, state),
      ),
    ),
    exportGetterBindingIds: proven(
      installed("d", (write) =>
        isCanonicalExportGetters(write, loaderBindingIds, state),
      ) && installed("o", (write) => isCanonicalOwnPropertyCheck(write, state)),
    ),
  };
};

const helperFunction = (
  write: t.AssignmentExpression,
  state: JavaScriptSemanticAnalysisState,
):
  | { readonly parameters: string[]; readonly body: t.Node | undefined }
  | undefined => {
  const fn = write.right;
  if (
    write.operator !== "=" ||
    !(t.isArrowFunctionExpression(fn) || t.isFunctionExpression(fn)) ||
    fn.async ||
    fn.generator ||
    fn.params.length !== 2
  )
    return undefined;
  const parameters = fn.params.flatMap(
    (node) => bindingIdOf(node, state) ?? [],
  );
  return parameters.length === 2 && parameters[0] !== parameters[1]
    ? { parameters, body: soleStatement(fn.body) }
    : undefined;
};

const bindingIdOf = (
  node: t.Node | null | undefined,
  state: JavaScriptSemanticAnalysisState,
): string | undefined =>
  t.isIdentifier(node)
    ? resolveSemanticBindingState(state, node, node.name)?.bindingId
    : undefined;

const soleStatement = (node: t.Node): t.Node | undefined => {
  let current: t.Node | undefined = node;
  while (t.isBlockStatement(current))
    current = current.body.length === 1 ? current.body[0] : undefined;
  return current;
};

const callsWith = (
  node: t.Node | null | undefined,
  state: JavaScriptSemanticAnalysisState,
  ...bindingIds: readonly (string | null)[]
): node is t.CallExpression =>
  t.isCallExpression(node) &&
  node.arguments.length === bindingIds.length &&
  bindingIds.every(
    (id, index) =>
      id === null || sameBinding(node.arguments[index]!, id, state),
  );

const isCanonicalExportGetters = (
  write: t.AssignmentExpression,
  loaderBindingIds: ReadonlySet<string>,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  const helper = helperFunction(write, state);
  const [exportsId, definitionId] = helper?.parameters ?? [];
  const loop = helper?.body;
  if (
    exportsId === undefined ||
    definitionId === undefined ||
    !t.isForInStatement(loop) ||
    !sameBinding(loop.right, definitionId, state) ||
    !t.isVariableDeclaration(loop.left) ||
    loop.left.declarations.length !== 1 ||
    loop.left.declarations[0]?.init != null
  )
    return false;
  const keyId = bindingIdOf(loop.left.declarations[0]?.id, state);
  if (keyId === undefined || keyId === exportsId || keyId === definitionId)
    return false;
  const ownProperty = (node: t.Node, objectId: string): boolean =>
    callsWith(node, state, objectId, keyId) &&
    t.isMemberExpression(node.callee) &&
    semanticStaticPropertyKey(node.callee.property, node.callee.computed) ===
      "o" &&
    loaderBindingIds.has(bindingIdOf(node.callee.object, state) ?? "");
  const statement = soleStatement(loop.body);
  let test: t.Node | undefined;
  let define: t.Node | undefined;
  if (t.isIfStatement(statement) && statement.alternate == null) {
    const consequent = soleStatement(statement.consequent);
    test = statement.test;
    if (t.isExpressionStatement(consequent)) define = consequent.expression;
  } else if (
    t.isExpressionStatement(statement) &&
    t.isLogicalExpression(statement.expression, { operator: "&&" })
  ) {
    test = statement.expression.left;
    define = statement.expression.right;
  }
  if (
    !t.isLogicalExpression(test, { operator: "&&" }) ||
    !ownProperty(test.left, definitionId) ||
    !t.isUnaryExpression(test.right, { operator: "!" }) ||
    !ownProperty(test.right.argument, exportsId) ||
    !callsWith(define, state, exportsId, keyId, null) ||
    !isUnmodifiedGlobalReference(define.callee, state, [
      "Object",
      "defineProperty",
    ])
  )
    return false;
  const descriptor = define.arguments[2];
  const [enumerable, getter, ...others] = t.isObjectExpression(descriptor)
    ? descriptor.properties
    : [];
  return (
    others.length === 0 &&
    t.isObjectProperty(enumerable, { computed: false }) &&
    t.isIdentifier(enumerable.key, { name: "enumerable" }) &&
    (t.isBooleanLiteral(enumerable.value, { value: true }) ||
      (t.isUnaryExpression(enumerable.value, { operator: "!" }) &&
        t.isNumericLiteral(enumerable.value.argument, { value: 0 }))) &&
    t.isObjectProperty(getter, { computed: false }) &&
    t.isIdentifier(getter.key, { name: "get" }) &&
    t.isMemberExpression(getter.value, { computed: true }) &&
    sameBinding(getter.value.object, definitionId, state) &&
    sameBinding(getter.value.property, keyId, state)
  );
};

const isCanonicalOwnPropertyCheck = (
  write: t.AssignmentExpression,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  const helper = helperFunction(write, state);
  const body = helper?.body;
  const call = t.isReturnStatement(body) ? body.argument : body;
  return (
    helper !== undefined &&
    callsWith(call, state, ...helper.parameters) &&
    isUnmodifiedGlobalReference(call.callee, state, [
      "Object",
      "prototype",
      "hasOwnProperty",
      "call",
    ]) &&
    !ambientPathMayHaveChanged(state, [
      "global",
      "Function",
      "prototype",
      "call",
    ])
  );
};

const isCanonicalInteropGetter = (
  write: t.AssignmentExpression,
  loaderBindingIds: ReadonlySet<string>,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  const helper = write.right;
  if (
    write.operator !== "=" ||
    !(t.isArrowFunctionExpression(helper) || t.isFunctionExpression(helper)) ||
    helper.async ||
    helper.generator ||
    helper.params.length !== 1
  )
    return false;
  const moduleId = bindingIdOf(helper.params[0], state);
  if (moduleId === undefined) return false;
  if (!t.isBlockStatement(helper.body))
    return selectsDefaultGetter(helper.body, moduleId, state);
  const [declaration, ...statements] = helper.body.body;
  if (
    !t.isVariableDeclaration(declaration) ||
    declaration.declarations.length !== 1
  )
    return false;
  const [getter] = declaration.declarations;
  const getterId = bindingIdOf(getter?.id, state);
  const last = statements.at(-1);
  if (
    getterId === undefined ||
    getterId === moduleId ||
    !t.isReturnStatement(last) ||
    !selectsDefaultGetter(getter?.init, moduleId, state)
  )
    return false;
  const expressions = statements.flatMap((statement) => {
    const expression = t.isReturnStatement(statement)
      ? statement.argument
      : t.isExpressionStatement(statement)
        ? statement.expression
        : undefined;
    return t.isSequenceExpression(expression)
      ? expression.expressions
      : [expression];
  });
  const [definition, result] = expressions;
  return (
    expressions.length === 2 &&
    t.isNode(result) &&
    sameBinding(result, getterId, state) &&
    definesGetterAlias(definition, getterId, loaderBindingIds, state)
  );
};

const definesGetterAlias = (
  node: t.Node | null | undefined,
  getterId: string,
  loaderBindingIds: ReadonlySet<string>,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  if (
    !callsWith(node, state, getterId, null) ||
    !t.isMemberExpression(node.callee) ||
    semanticStaticPropertyKey(node.callee.property, node.callee.computed) !==
      "d" ||
    !loaderBindingIds.has(bindingIdOf(node.callee.object, state) ?? "")
  )
    return false;
  const definitions = node.arguments[1];
  if (!t.isObjectExpression(definitions) || definitions.properties.length !== 1)
    return false;
  const [alias] = definitions.properties;
  return (
    t.isObjectProperty(alias) &&
    semanticStaticPropertyKey(alias.key, alias.computed) === "a" &&
    sameBinding(alias.value, getterId, state)
  );
};

const selectsDefaultGetter = (
  node: t.Node | null | undefined,
  moduleId: string,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  if (
    !t.isConditionalExpression(node) ||
    !t.isLogicalExpression(node.test, { operator: "&&" }) ||
    !sameBinding(node.test.left, moduleId, state) ||
    !readsMember(node.test.right, moduleId, "__esModule", state)
  )
    return false;
  const selected = getterResult(node.consequent);
  const original = getterResult(node.alternate);
  return (
    readsMember(selected, moduleId, "default", state) &&
    original !== undefined &&
    sameBinding(original, moduleId, state)
  );
};

const readsMember = (
  node: t.Node | undefined,
  objectId: string,
  key: string,
  state: JavaScriptSemanticAnalysisState,
): boolean =>
  t.isMemberExpression(node) &&
  semanticStaticPropertyKey(node.property, node.computed) === key &&
  sameBinding(node.object, objectId, state);

const getterResult = (node: t.Node): t.Node | undefined => {
  if (
    !(t.isArrowFunctionExpression(node) || t.isFunctionExpression(node)) ||
    node.async ||
    node.generator ||
    node.params.length !== 0
  )
    return undefined;
  const body = soleStatement(node.body);
  return t.isReturnStatement(body) ? (body.argument ?? undefined) : body;
};

const isInstalledBeforeEntryDispatch = (
  write: t.AssignmentExpression,
  body: t.BlockStatement,
  loader: WebpackStartupLoader,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  let statement = state.parentsByNode.get(write);
  while (t.isSequenceExpression(statement))
    statement = state.parentsByNode.get(statement);
  if (!t.isExpressionStatement(statement) || !body.body.includes(statement))
    return false;
  let entry: t.CallExpression | undefined;
  traverseJavaScriptValueAst(body, state.erasedSyntaxNodes, {
    skip: () => entry !== undefined,
    enter: (node, _parent, ancestors) => {
      if (
        t.isCallExpression(node) &&
        t.isIdentifier(node.callee) &&
        loader.bindingIds.has(identifierBindingId(state, node.callee) ?? "") &&
        runsAtBootstrapStartup(
          ancestors().filter((ancestor) => !isInvokedInPlace(ancestor, state)),
          loader,
          state,
        )
      )
        entry = node;
    },
  });
  return entry?.start != null && write.end != null && write.end <= entry.start;
};

const isInvokedInPlace = (
  node: t.Node,
  state: JavaScriptSemanticAnalysisState,
): boolean => {
  if (
    !(t.isArrowFunctionExpression(node) || t.isFunctionExpression(node)) ||
    node.async ||
    node.generator
  )
    return false;
  const parent = state.parentsByNode.get(node);
  return t.isCallExpression(parent) && parent.callee === node;
};

const bootstrapProofForLoaderCall = (
  call: t.CallExpression | t.OptionalCallExpression,
  loaderBindingId: string,
  state: JavaScriptSemanticAnalysisState,
): BootstrapExternals | undefined => {
  for (
    let ancestor = state.parentsByNode.get(call);
    ancestor !== undefined;
    ancestor = state.parentsByNode.get(ancestor)
  ) {
    if (!t.isCallExpression(ancestor)) continue;
    const proof = bootstrapExternals(ancestor, state);
    if (proof?.loaderBindingIds.has(loaderBindingId)) return proof;
  }
  return undefined;
};

const sameBinding = (
  node: t.Node,
  bindingId: string,
  state: JavaScriptSemanticAnalysisState,
): boolean =>
  t.isIdentifier(node) && identifierBindingId(state, node) === bindingId;

export const bootstrapExternals = (
  call: t.CallExpression,
  state: JavaScriptSemanticAnalysisState,
): BootstrapExternals | null => {
  let byCall = proofs.get(state);
  if (byCall === undefined) {
    byCall = new WeakMap();
    proofs.set(state, byCall);
  }
  const cached = byCall.get(call);
  if (cached !== undefined) return cached;
  const proof = proveBootstrapExternals(call, state);
  byCall.set(call, proof);
  return proof;
};

const proveBootstrapExternals = (
  call: t.CallExpression,
  state: JavaScriptSemanticAnalysisState,
): BootstrapExternals | null => {
  const bootstrap = javascriptBootstrapAt(call, state);
  if (
    bootstrap === undefined ||
    !singleDefinition(state, bootstrap.loaderBindingId, "function")
  )
    return null;
  const loaderBindingIds = new Set([bootstrap.loaderBindingId]);
  const factories = bootstrap.table.properties.flatMap((property) => {
    const factory = moduleFactory(property);
    return factory === undefined ? [] : [{ property, factory }];
  });
  for (const { factory } of factories) {
    const loaderParameter = javascriptBundlerFactoryRoles(
      factory,
      BOOTSTRAP_RUNTIME,
    ).loader;
    const bindingId =
      loaderParameter === undefined
        ? undefined
        : identifierBindingId(state, loaderParameter);
    if (
      bindingId !== undefined &&
      singleDefinition(state, bindingId, "parameter")
    )
      loaderBindingIds.add(bindingId);
  }
  const integrity = proveJavaScriptBootstrapIntegrity(
    call,
    bootstrap,
    loaderBindingIds,
    state,
  );
  if (integrity === undefined) return null;
  const externals = new Map<string, JavaScriptModuleOrigin | null>();
  for (const { property, factory } of factories) {
    const key = modulePropertyName(property);
    const specifier = integrity.replacedKeys.has(key)
      ? undefined
      : externalSpecifier(factory, state);
    const replaceable =
      !integrity.contained || integrity.cachedKeys?.has(key) === false;
    if (specifier === undefined || externals.has(key)) externals.set(key, null);
    else
      externals.set(
        key,
        replaceable
          ? { ...specifier, loaderAuthority: "candidate" }
          : specifier,
      );
  }
  return {
    replacedKeys: integrity.replacedKeys,
    loaderProven: integrity.contained && integrity.cachedKeys?.size !== 0,
    loaderBindingIds,
    ...canonicalWebpackRuntimeHelpers(loaderBindingIds, bootstrap.body, state),
    externals,
  };
};

const externalSpecifier = (
  factory: t.FunctionExpression | t.ArrowFunctionExpression | t.ObjectMethod,
  state: JavaScriptSemanticAnalysisState,
): JavaScriptModuleOrigin | undefined => {
  const moduleParameter = javascriptBundlerFactoryRoles(
    factory,
    BOOTSTRAP_RUNTIME,
  ).module;
  if (
    moduleParameter === undefined ||
    factory.generator ||
    factory.async ||
    (t.isObjectMethod(factory) && factory.kind !== "method")
  )
    return undefined;
  let expression: t.Node | undefined;
  if (t.isBlockStatement(factory.body)) {
    const [statement] = factory.body.body;
    if (factory.body.body.length !== 1 || !t.isExpressionStatement(statement))
      return undefined;
    expression = statement.expression;
  } else expression = factory.body;
  if (
    !t.isAssignmentExpression(expression, { operator: "=" }) ||
    !t.isMemberExpression(expression.left) ||
    !t.isIdentifier(expression.left.object) ||
    semanticStaticPropertyKey(
      expression.left.property,
      expression.left.computed,
    ) !== "exports"
  )
    return undefined;
  const moduleBinding = resolveSemanticBindingState(
    state,
    moduleParameter,
    moduleParameter.name,
  );
  const target = resolveSemanticBindingState(
    state,
    expression.left.object,
    expression.left.object.name,
  );
  if (
    moduleBinding === undefined ||
    target?.bindingId !== moduleBinding.bindingId
  )
    return undefined;
  const required = semanticReplaceableRequireOrigin(expression.right, state);
  return required !== undefined && required.importedPath.length === 0
    ? required
    : undefined;
};

const singleDefinition = (
  state: JavaScriptSemanticAnalysisState,
  bindingId: string,
  kind: "function" | "parameter",
): boolean => {
  const definitions = state.bindingsById.get(bindingId)?.definitions;
  return definitions?.length === 1 && definitions[0]?.kind === kind;
};
