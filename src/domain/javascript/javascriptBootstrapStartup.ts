import * as t from "@babel/types";

import type { javascriptBootstrapAt } from "./javascriptBootstrap.js";
import {
  runtimeFunctionParameters,
  semanticStaticPropertyKey,
  unwrapJavaScriptExpression,
} from "./javascriptAstValues.js";
import {
  identifierBindingId,
  type JavaScriptSemanticAnalysisState,
} from "./javascriptSemanticState.js";
import {
  childNodes,
  traverseJavaScriptValueAst,
} from "./javascriptSemanticTraversal.js";
import { argumentValue } from "./javascriptStaticAnalysisHelpers.js";

export type JavaScriptBootstrap = NonNullable<
  ReturnType<typeof javascriptBootstrapAt>
>;

export interface JavaScriptBootstrapStartupStep {
  readonly kind: "load" | "helper";
  readonly key: string;
}

export interface JavaScriptBootstrapStartup {
  readonly steps: readonly JavaScriptBootstrapStartupStep[];
  readonly helpers: ReadonlyMap<string, t.Function | null>;
  readonly runtimeBindingIds: ReadonlySet<string>;
}

export const javascriptBootstrapStartup = (
  bootstrap: JavaScriptBootstrap,
  state: JavaScriptSemanticAnalysisState,
): JavaScriptBootstrapStartup | undefined => {
  const runtimeBindingIds = declaredBindings(bootstrap, state);
  const walker = new StartupWalker(bootstrap, runtimeBindingIds, state);
  walker.runs(bootstrap.body.body);
  return walker.steps.some(({ kind }) => kind === "load")
    ? { steps: walker.steps, helpers: walker.helpers, runtimeBindingIds }
    : undefined;
};

const declaredBindings = (
  bootstrap: JavaScriptBootstrap,
  state: JavaScriptSemanticAnalysisState,
): ReadonlySet<string> => {
  const ids = new Set<string>();
  traverseJavaScriptValueAst(bootstrap.body, state.erasedSyntaxNodes, {
    skip: (node) => node === bootstrap.table,
    enter: (node) => {
      if (!t.isVariableDeclarator(node) && !t.isFunctionDeclaration(node))
        return;
      const id = t.isIdentifier(node.id)
        ? identifierBindingId(state, node.id)
        : undefined;
      if (id !== undefined) ids.add(id);
    },
  });
  return ids;
};

class StartupWalker {
  readonly helpers = new Map<string, t.Function | null>();
  readonly steps: JavaScriptBootstrapStartupStep[] = [];
  private readonly moduleValueIds = new Set<string>();

  constructor(
    private readonly bootstrap: JavaScriptBootstrap,
    private readonly runtimeBindingIds: ReadonlySet<string>,
    private readonly state: JavaScriptSemanticAnalysisState,
  ) {}

  runs(statements: readonly t.Statement[]): boolean {
    return statements.every((statement) => this.statement(statement));
  }

  private statement(statement: t.Statement): boolean {
    if (t.isFunctionDeclaration(statement) || t.isEmptyStatement(statement))
      return true;
    if (t.isExpressionStatement(statement))
      return this.expression(statement.expression);
    return (
      t.isVariableDeclaration(statement) &&
      statement.declarations.every(
        ({ id, init }) =>
          t.isIdentifier(id) &&
          (init === null || init === undefined || this.declares(id, init)),
      )
    );
  }

  private declares(id: t.Identifier, init: t.Expression): boolean {
    if (!this.expression(init)) return false;
    const bindingId = identifierBindingId(this.state, id);
    if (
      bindingId !== undefined &&
      ((t.isCallExpression(init) && this.isLoader(init.callee)) ||
        (t.isObjectExpression(init) && init.properties.length === 0))
    )
      this.moduleValueIds.add(bindingId);
    return true;
  }

  private expression(value: t.Node): boolean {
    const { node } = unwrapJavaScriptExpression(value);
    if (t.isSequenceExpression(node))
      return node.expressions.every((value) => this.expression(value));
    if (t.isAssignmentExpression(node, { operator: "=" }))
      return this.assignment(node);
    if (t.isCallExpression(node)) return this.call(node);
    return this.inert(node);
  }

  private assignment({ left, right }: t.AssignmentExpression): boolean {
    if (t.isIdentifier(left)) {
      const bindingId = identifierBindingId(this.state, left) ?? "";
      this.moduleValueIds.delete(bindingId);
      return this.runtimeBindingIds.has(bindingId) && this.expression(right);
    }
    if (!t.isMemberExpression(left)) return false;
    const key = semanticStaticPropertyKey(left.property, left.computed);
    if (key === null) return false;
    if (this.isLoader(left.object)) {
      this.helpers.set(
        key,
        t.isFunction(right) && !this.helpers.has(key) ? right : null,
      );
      return this.expression(right);
    }
    return (
      t.isMemberExpression(left.object) &&
      this.isLoader(left.object.object) &&
      semanticStaticPropertyKey(left.object.property, left.object.computed) ===
        "f" &&
      this.expression(right)
    );
  }

  private call(call: t.CallExpression): boolean {
    const { callee } = call;
    if (this.isLoader(callee)) {
      const [argument] = call.arguments;
      const key = argumentValue(
        t.isAssignmentExpression(argument, { operator: "=" })
          ? argument.right
          : argument,
      );
      if (call.arguments.length !== 1 || key === undefined) return false;
      this.steps.push({ kind: "load", key });
      return true;
    }
    if (t.isMemberExpression(callee) && this.isLoader(callee.object)) {
      const key = semanticStaticPropertyKey(callee.property, callee.computed);
      if (
        key === null ||
        !call.arguments.every(
          (argument) =>
            t.isIdentifier(argument) &&
            this.moduleValueIds.has(
              identifierBindingId(this.state, argument) ?? "",
            ),
        )
      )
        return false;
      this.steps.push({ kind: "helper", key });
      return true;
    }
    return (
      (t.isArrowFunctionExpression(callee) || t.isFunctionExpression(callee)) &&
      !callee.async &&
      !callee.generator &&
      call.arguments.length === 0 &&
      runtimeFunctionParameters(callee).length === 0 &&
      t.isBlockStatement(callee.body) &&
      this.runs(callee.body.body)
    );
  }

  private inert(node: t.Node): boolean {
    if (t.isIdentifier(node)) return !this.isLoader(node);
    if (t.isObjectMethod(node)) return node.kind === "method";
    if (t.isFunction(node) || t.isLiteral(node))
      return !t.isTemplateLiteral(node);
    if (t.isMemberExpression(node))
      return (
        this.inert(node.object) &&
        (!node.computed || t.isStringLiteral(node.property))
      );
    if (t.isObjectProperty(node))
      return (
        semanticStaticPropertyKey(node.key, node.computed) !== null &&
        semanticStaticPropertyKey(node.key, node.computed) !== "__proto__" &&
        this.inert(node.value)
      );
    if (t.isUnaryExpression(node))
      return (
        ["!", "void", "typeof"].includes(node.operator) &&
        this.inert(node.argument)
      );
    if (t.isBinaryExpression(node))
      return (
        ["===", "!=="].includes(node.operator) &&
        this.inert(node.left) &&
        this.inert(node.right)
      );
    return (
      (t.isObjectExpression(node) ||
        t.isArrayExpression(node) ||
        t.isConditionalExpression(node) ||
        t.isLogicalExpression(node)) &&
      childNodes(node).every((child) => this.inert(child))
    );
  }

  private isLoader(node: t.Node): boolean {
    return (
      t.isIdentifier(node) &&
      identifierBindingId(this.state, node) === this.bootstrap.loaderBindingId
    );
  }
}
